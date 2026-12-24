import {afterEach, expect, test} from 'bun:test';
import {chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CliAccountStore} from '../src/cliAccountStore';
import {CliAccountManager, classifyCliAccountProbe, cliAccountEnvironment, type CliAccountLogin} from '../src/cliAccountManager';
import {HOST_CLI_ACCOUNT_ID, normalizeCliAccountAdminRequest} from '../src/cliAccountProtocol';
import {AiTerminalService} from '../src/aiTerminalService';
import {normalizeAiTerminalRequest, normalizeAiTerminalResponse} from '../src/aiTerminalProtocol';
import {createAiTerminalRemoteGateway} from '../src/aiTerminalRemoteGateway';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
import {AGENTSTOZ_USE_MCP_TOOLS, agentsToZUseMcpActionForTool} from '../agentstoz-use-mcp-server';
import {carryCliConversation} from '../src/cliAccountConversation';
import {CLAUDE_SHARED_MCP_FILE, adoptCliSharedSetup, releaseCliSharedSetup} from '../src/cliAccountSetup';
import {normalizeCliAccountSetupStates} from '../src/cliAccountProtocol';
import {readlinkSync} from 'node:fs';

const dirs:string[]=[], services:AiTerminalService[]=[], managers:CliAccountManager[]=[];
afterEach(async()=>{await Promise.all(services.splice(0).map(s=>s.shutdown()));await Promise.all(managers.splice(0).map(m=>m.shutdown()));for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
function fixture() {const dir=mkdtempSync(join(tmpdir(),'atz-accounts-'));dirs.push(dir);return {dir,store:new CliAccountStore(dir)};}
const rid=()=>crypto.randomUUID();
const project='project-account-one', other='project-account-two';
test('listing does not create files or inspect/copy the existing host credentials',()=>{
  const {dir,store}=fixture();const host=join(dir,'host-auth');writeFileSync(host,'PRIVATE');
  const manager=new CliAccountManager({store,executable:()=>null});managers.push(manager);
  expect(manager.list('codex')).toEqual([{id:HOST_CLI_ACCOUNT_ID,agent:'codex',label:'현재 CLI 계정',authState:'unknown',checkedAt:null,loginState:'idle'}]);
  expect(store.selected(project,'codex')).toBe(HOST_CLI_ACCOUNT_ID);
  expect(existsSync(store.root)).toBe(false);expect(readFileSync(host,'utf8')).toBe('PRIVATE');
});
test('concurrent registration and a retry after restart create one isolated account',async()=>{
  const {store}=fixture(), requestId=rid();
  const accounts=await Promise.all([store.create('codex','업무',requestId),new CliAccountStore(store.root+'/..').create('codex','업무',requestId)]);
  expect(accounts[0]!.id).toBe(accounts[1]!.id);expect(store.profiles('codex')).toHaveLength(1);
  expect(lstatSync(store.directory(accounts[0]!.id)).isDirectory()).toBe(true);
  if(process.platform!=='win32'){expect(lstatSync(store.file).mode&0o777).toBe(0o600);expect(lstatSync(store.root).mode&0o777).toBe(0o700);}
  await expect(store.create('claude','다른 계정',requestId)).rejects.toThrow('요청 ID');
});
test('selection persists per project and CLI, and retry cannot reverse a later selection',async()=>{
  const {dir,store}=fixture();const a=await store.create('codex','A',rid()),b=await store.create('codex','B',rid()),c=await store.create('claude','C',rid()), switchId=rid();
  await store.select(project,'codex',a.id,switchId);await store.select(project,'codex',b.id,rid());
  await new CliAccountStore(dir).select(project,'codex',a.id,switchId);
  expect(store.selected(project,'codex')).toBe(b.id);expect(store.selected(other,'codex')).toBe(HOST_CLI_ACCOUNT_ID);expect(store.selected(project,'claude')).toBe(HOST_CLI_ACCOUNT_ID);
  await expect(store.select(project,'codex',c.id,rid())).rejects.toThrow('CLI');
  await expect(store.select(project,'codex','../../auth.json',rid())).rejects.toThrow();
  await store.edit(b.id,null,rid(),()=>false);expect(store.selected(project,'codex')).toBe(HOST_CLI_ACCOUNT_ID);
  expect(existsSync(join(store.root,b.id))).toBe(true); // archival never deletes provider credentials/history.
});
test('in-use accounts cannot be archived, and duplicate labels cannot silently change identity',async()=>{
  const {store}=fixture();const a=await store.create('claude','A',rid());await store.create('claude','B',rid());
  await expect(store.edit(a.id,null,rid(),()=>true)).rejects.toThrow('실행 중');
  await expect(store.edit(a.id,'B',rid(),()=>false)).rejects.toThrow('계정 이름');
  await store.edit(a.id,'회사',rid(),()=>false);expect(store.record(a.id).label).toBe('회사');
});
test('unsafe credential files, directory replacement and registry symlinks fail closed',async()=>{
  if(process.platform==='win32')return;
  const {dir,store}=fixture();const a=await store.create('codex','A',rid()),path=store.directory(a.id);
  const secret=join(path,'auth.json');
  writeFileSync(secret,'PRIVATE',{mode:0o600});
  chmodSync(secret,0o644);
  expect(()=>store.directory(a.id)).toThrow('접근 권한');chmodSync(secret,0o600);
  renameSync(path,path+'.old');mkdirSync(path,{mode:0o700});expect(()=>store.directory(a.id)).toThrow('변경');
  renameSync(store.file,store.file+'.old');symlinkSync(store.file+'.old',store.file);expect(()=>store.profiles('codex')).toThrow('읽을 수');
  expect(readFileSync(join(dir,'cli-accounts-v1',a.id+'.old','auth.json'),'utf8')).toBe('PRIVATE');
});
test('provider tokens, alternate gateways and sidecar capabilities do not override an explicit account',()=>{
  const env=cliAccountEnvironment('claude','/private/profile',{HOME:'/user',PATH:'/bin',OPENAI_API_KEY:'SECRET',CODEX_HOME:'/old',ANTHROPIC_API_KEY:'SECRET',CLAUDE_CODE_OAUTH_TOKEN:'SECRET',CLAUDE_CODE_USE_BEDROCK:'1',ANTHROPIC_BASE_URL:'https://example.invalid',AGENTSTOZ_RUNTIME_CAPABILITY:'SECRET',SUPABASE_SERVICE_ROLE_KEY:'SECRET',SSH_TTY:'tty'});
  expect(env).toEqual({HOME:'/user',PATH:'/bin',CLAUDE_CONFIG_DIR:'/private/profile',LANG:'en_US.UTF-8'});
});
test('live Workroom reattachment resolves the recorded CLI profile without running the provider or loading a newer default',async()=>{
  const {dir,store}=fixture();
  const original=await store.create('codex','Original',rid()), selected=await store.create('codex','Selected',rid());
  await store.select(project,'codex',selected.id,rid());
  const manager=new CliAccountManager({store,executable:()=>{throw Error('Reattachment must not run the CLI');}});
  managers.push(manager);
  const before=readFileSync(store.file,'utf8'), base={HOME:dir,OPENAI_API_KEY:'host-token'};
  const resumed=manager.reconnectEnvironment('codex',original.id,base);
  expect(resumed).toMatchObject({accountId:original.id,label:'Original',env:{CODEX_HOME:store.directory(original.id)}});
  expect(resumed.env.OPENAI_API_KEY).toBeUndefined();
  expect(readFileSync(store.file,'utf8')).toBe(before);
  expect(store.selected(project,'codex')).toBe(selected.id);
  expect(()=>manager.reconnectEnvironment('claude',original.id,base)).toThrow('CLI 계정');
  await store.edit(original.id,null,rid(),()=>false);
  expect(()=>manager.reconnectEnvironment('codex',original.id,base)).toThrow();
});
test('only verified subscription login status counts; provider output cannot enter a public summary',()=>{
  expect(classifyCliAccountProbe('codex',true,'Logged in using ChatGPT\n')).toBe('signed-in');
  expect(classifyCliAccountProbe('codex',false,'Not logged in')).toBe('signed-out');
  expect(classifyCliAccountProbe('codex',true,'Logged in using an API key: SECRET')).toBe('unknown');
  expect(classifyCliAccountProbe('claude',true,JSON.stringify({loggedIn:true,authMethod:'claude.ai',email:'private@example.com',token:'SECRET'}))).toBe('signed-in');
  expect(classifyCliAccountProbe('claude',true,JSON.stringify({loggedIn:true,authMethod:'api_key'}))).toBe('unknown');
  expect(classifyCliAccountProbe('claude',false,'broken SECRET')).toBe('unknown');
});
test('login is single-flight, cancellation is not success, and registration stays after restart',async()=>{
  const {store}=fixture();const a=await store.create('codex','A',rid()),b=await store.create('claude','B',rid());let finish!:(v:boolean)=>void, starts=0;
  const manager=new CliAccountManager({store,executable:()=>'/fixture/cli',probe:async()=> 'signed-in',login:()=>{starts++;const finished=new Promise<boolean>(r=>finish=r);return {finished,stop:async()=>{finish(false);await finished;}};}});managers.push(manager);
  const login={operation:'login',accountId:a.id,requestId:rid()};await manager.manage(login);await manager.manage(login);expect(starts).toBe(1);
  // The refusal names the account still signing in, so the person knows which card to finish or cancel.
  await expect(manager.manage({operation:'login',accountId:b.id,requestId:rid()})).rejects.toThrow('Codex 「A」의 공식 로그인이 진행 중입니다.');
  await manager.manage({operation:'cancel-login',accountId:a.id,requestId:rid()});expect(manager.list('codex')[1]).toMatchObject({authState:'unknown',loginState:'failed'});
  expect(JSON.stringify(manager.list('codex'))).not.toContain(store.root);
  expect(new CliAccountManager({store,executable:()=>null}).list('codex')[1]).toMatchObject({id:a.id,authState:'unknown',loginState:'idle'});
});
function terminalFixture(probeGate?:()=>Promise<void>,login?:()=>CliAccountLogin,deps:Record<string,unknown>={}) {
  const {dir,store}=fixture();let pid=100_000;const children=new Map<number,()=>void>();const launches:{args:string[];env:Record<string,string|undefined>}[]=[];
  let service:AiTerminalService;
  const manager=new CliAccountManager({store,executable:()=>'/fixture/cli',probe:async()=>{await probeGate?.();return 'signed-in';},inUse:id=>service.accountInUse(id),login});managers.push(manager);
  service=new AiTerminalService({accounts:manager,resolveTarget:async id=>{if(![project,other].includes(id))throw Error('unregistered');return {cwd:dir};},executable:()=>'/fixture/cli',env:{HOME:dir,OPENAI_API_KEY:'HOST_SECRET'},headlessScreen:false,codexHookTrustSupported:async()=>false,resume:async()=>null,
    signalGroup:p=>children.get(p)?.(),spawn:(args,options:any)=>{
      const n=++pid;launches.push({args,env:options.env});let finish!:(v:number)=>void;const exited=new Promise<number>(r=>finish=r);
      const stop=()=>{finish(0);options.terminal.exit();};children.set(n,stop);
      return {pid:n,exited,kill:stop,terminal:{write:s=>s.length,resize:()=>{},close:()=>{}}};
    },...deps});services.push(service);
  const call=(r:object)=>service.perform({requestId:rid(),...r});
  const start=(accountId?:string)=>call({operation:'start',targetId:project,agent:'codex',cols:80,rows:24,...(accountId?{accountId}:{})});
  return {store,manager,service,launches,call,start};
}
test('new starts use the selected profile; running sessions and restart keep their original account',async()=>{
  const f=terminalFixture(),a=await f.store.create('codex','A',rid()),b=await f.store.create('codex','B',rid());
  const host=(await f.start()).session!;expect(f.launches[0]!.env.OPENAI_API_KEY).toBe('HOST_SECRET');
  await f.call({operation:'accounts',accountAction:'select',targetId:project,agent:'codex',accountId:a.id});
  const first=(await f.start()).session!;expect(first).toMatchObject({accountId:a.id,accountLabel:'A'});expect(f.launches[1]!.env.OPENAI_API_KEY).toBeUndefined();
  expect(f.launches[1]!.env.CODEX_HOME).toBe(f.store.directory(a.id));expect(f.launches[1]!.args).toContain('cli_auth_credentials_store="file"');
  await f.call({operation:'accounts',accountAction:'select',targetId:project,agent:'codex',accountId:b.id});
  const second=(await f.start()).session!;expect(second.accountId).toBe(b.id);expect(f.service.runningSession(first.id)?.accountId).toBe(a.id);
  const restarted=await f.call({operation:'start',targetId:project,agent:'codex',cols:80,rows:24,resumeFrom:first.id});
  expect(restarted.session?.accountId).toBe(a.id);expect(f.launches.at(-1)!.env.CODEX_HOME).toBe(f.store.directory(a.id));
  expect(f.service.runningSession(host.id)?.accountId).toBe(HOST_CLI_ACCOUNT_ID);
  await expect(f.manager.manage({operation:'archive',accountId:b.id,requestId:rid()})).rejects.toThrow('실행 중');
  normalizeAiTerminalResponse(await f.call({operation:'accounts',accountAction:'list',targetId:project,agent:'codex'}));
});
test('restricted host-only launches cannot inherit a project account choice',async()=>{
  const f=terminalFixture(),a=await f.store.create('claude','A',rid());await f.store.select(project,'claude',a.id,rid());
  const r=await f.service.perform({operation:'start',requestId:rid(),targetId:project,agent:'claude',cols:80,rows:24},undefined,{launchProfile:{permissionMode:'dontAsk',tools:[],allowedTools:[],disallowedTools:[]}});
  expect(r.session!.accountId).toBe(HOST_CLI_ACCOUNT_ID);expect(f.launches[0]!.env.CLAUDE_CONFIG_DIR).toBeUndefined();
});
test('remote account access requires its separate grant and uses the mapped project on the host',async()=>{
  const f=terminalFixture();let granted=false,active=true;
  const gateway=createAiTerminalRemoteGateway({service:f.service,active:()=>active,resolve:async()=>[{controlId:'control-account-one',runtimeTargetId:project}],consent:async()=>({targetIds:new Set([project]),workspaceScopes:granted?['account.select']:[],isActive:()=>active})});
  const request={operation:'accounts' as const,accountAction:'list' as const,requestId:rid(),agent:'codex' as const,targetId:'control-account-one'};
  await expect(gateway(request,[],'owner')).rejects.toThrow('별도로');granted=true;
  const r=await gateway(request,[],'owner');expect(r.accounts?.selectedAccountId).toBe(HOST_CLI_ACCOUNT_ID);expect(JSON.stringify(r)).not.toContain(f.store.root);
  await expect(gateway({...request,targetId:other},[],'owner')).rejects.toThrow();active=false;await expect(gateway(request,[],'owner')).rejects.toThrow();
});
test('revocation during the login-status probe prevents the selection write and any new process',async()=>{
  let release!:()=>void;let reached!:()=>void;const waiting=new Promise<void>(r=>release=r),seen=new Promise<void>(r=>reached=r);
  const f=terminalFixture(async()=>{reached();await waiting;}),a=await f.store.create('codex','A',rid());let granted=true;
  const result=f.service.perform({operation:'accounts',accountAction:'select',targetId:project,agent:'codex',accountId:a.id,requestId:rid()},
    {owner:'remote-owner',targets:new Set([project]),deviceConsentActive:()=>true,isActive:()=>true,accountSelectionAllowed:()=>granted});
  await seen;granted=false;release();await expect(result).rejects.toThrow('권한');expect(f.store.selected(project,'codex')).toBe(HOST_CLI_ACCOUNT_ID);expect(f.launches).toHaveLength(0);
});
test('wire requests refuse paths, credentials, unsupported agents and account changes on resume',()=>{
  const r={operation:'accounts',accountAction:'list',targetId:project,agent:'codex',requestId:rid()};normalizeAiTerminalRequest(r);
  for(const bad of [{...r,path:'/private'},{...r,token:'SECRET'},{...r,agent:'hermes'},{...r,accountId:HOST_CLI_ACCOUNT_ID},{...r,accountAction:'select'}])expect(()=>normalizeAiTerminalRequest(bad)).toThrow();
  expect(()=>normalizeCliAccountAdminRequest({operation:'login',accountId:HOST_CLI_ACCOUNT_ID,requestId:rid(),env:{TOKEN:'SECRET'}})).toThrow();
  // A restart may name another account (「이 세션을 이 계정으로」); it still carries no new request or permission change.
  expect(normalizeAiTerminalRequest({operation:'start',targetId:project,agent:'codex',requestId:rid(),cols:80,rows:24,resumeFrom:'session-example',accountId:HOST_CLI_ACCOUNT_ID}).accountId).toBe(HOST_CLI_ACCOUNT_ID);
  for(const extra of [{prompt:'hi'},{bypassPermissions:true}])expect(()=>normalizeAiTerminalRequest({operation:'start',targetId:project,agent:'codex',requestId:rid(),cols:80,rows:24,resumeFrom:'session-example',accountId:HOST_CLI_ACCOUNT_ID,...extra})).toThrow();
});
test('legacy remote requests keep the strict v1 session shape after a host account feature upgrade',async()=>{
  const f=terminalFixture();const gateway=createAiTerminalRemoteGateway({service:f.service,active:()=>true,resolve:async()=>[{controlId:'control-account-one',runtimeTargetId:project}],consent:async()=>({targetIds:new Set([project]),workspaceScopes:['account.select'],isActive:()=>true})});
  const r=await gateway({operation:'start',targetId:'control-account-one',agent:'codex',cols:80,rows:24,requestId:rid()},[],'owner');
  expect(r.session?.targetId).toBe('control-account-one');expect(r.session).not.toHaveProperty('accountId');expect(r.session).not.toHaveProperty('accountLabel');
  const explicit=await gateway({operation:'start',targetId:'control-account-one',agent:'codex',cols:80,rows:24,accountId:HOST_CLI_ACCOUNT_ID,requestId:rid()},[],'owner');
  expect(explicit.session).toMatchObject({accountId:HOST_CLI_ACCOUNT_ID});
});
test('a login admitted during a pending account probe cannot race a new session into that profile',async()=>{
  let release!:()=>void,reached!:()=>void,finish!:(ok:boolean)=>void;
  const gate=new Promise<void>(r=>release=r),seen=new Promise<void>(r=>reached=r),finished=new Promise<boolean>(r=>finish=r);
  const f=terminalFixture(async()=>{reached();await gate;},()=>({finished,stop:async()=>{finish(false);await finished;}}));
  const a=await f.store.create('codex','A',rid());const start=f.start(a.id);await seen;
  await f.manager.manage({operation:'login',accountId:a.id,requestId:rid()});release();
  await expect(start).rejects.toThrow('로그인');expect(f.launches).toHaveLength(0);
  await f.manager.manage({operation:'cancel-login',accountId:a.id,requestId:rid()});
});
test('MCP exposes only registered account metadata and selection; start accepts an explicit account ID',()=>{
  expect(AGENTSTOZ_USE_MCP_TOOLS.map(t=>t.name)).toContain('agentstoz_use_select_workroom_account');
  const args={portId:project,agent:'codex',accountId:HOST_CLI_ACCOUNT_ID,requestId:rid()};
  const r=agentsToZUseMcpActionForTool('agentstoz_use_select_workroom_account',args,'controller-fixture');expect(parseAgentsToZUseActionRequest(r)).toMatchObject({action:'select-workroom-account',accountId:HOST_CLI_ACCOUNT_ID});
  expect(parseAgentsToZUseActionRequest(agentsToZUseMcpActionForTool('agentstoz_use_start_workroom_session',args,'controller-fixture'))).toMatchObject({accountId:HOST_CLI_ACCOUNT_ID});
  expect(()=>agentsToZUseMcpActionForTool('agentstoz_use_select_workroom_account',{...args,token:'SECRET'},'controller-fixture')).toThrow();
  expect(()=>parseAgentsToZUseActionRequest({...r,accountId:'../../secret'})).toThrow();
});

// ── 2026-11-08: open-session switch, conversation carry and 「이 Mac 설정 함께 쓰기」 ──
const CODEX_THREAD='01a1b6e6-c38a-7703-9657-3fdd270e2c69', CLAUDE_ID='9f0f750a-df8a-48f2-baca-823450adca88';
test('an open session moves to another account, continues its conversation, and can come back to this Mac\'s login',async()=>{
  const carried:any[]=[];
  const f=terminalFixture(undefined,undefined,{resume:async()=>({agent:'codex',conversationId:CODEX_THREAD}),carryConversation:(input:any)=>{carried.push(input);return 'linked';}});
  const a=await f.store.create('codex','A',rid());
  const host=(await f.start()).session!;expect(host.accountId).toBe(HOST_CLI_ACCOUNT_ID);
  const moved=await f.call({operation:'start',targetId:project,agent:'codex',cols:80,rows:24,resumeFrom:host.id,accountId:a.id});
  expect(moved.session).toMatchObject({accountId:a.id,accountLabel:'A'});expect(moved.resumed).toBe(true);
  const launch=f.launches.at(-1)!;
  expect(launch.env.CODEX_HOME).toBe(f.store.directory(a.id));expect(launch.env.OPENAI_API_KEY).toBeUndefined();
  expect(launch.args.join(' ')).toContain('resume '+CODEX_THREAD);
  // Linked from where the old session kept it (this Mac's ~/.codex) into the new account, before the old CLI ended.
  expect(carried[0]).toMatchObject({agent:'codex',conversationId:CODEX_THREAD,to:{codexHome:f.store.directory(a.id)}});
  expect(carried[0].from.codexHome).toBeUndefined();
  expect(f.service.runningSession(host.id)).toBeFalsy();
  // Back to this Mac's login: from this Mac's environment again, not the account's.
  const back=await f.call({operation:'start',targetId:project,agent:'codex',cols:80,rows:24,resumeFrom:moved.session!.id,accountId:HOST_CLI_ACCOUNT_ID});
  expect(back.session!.accountId).toBe(HOST_CLI_ACCOUNT_ID);
  expect(f.launches.at(-1)!.env.CODEX_HOME).toBeUndefined();expect(f.launches.at(-1)!.env.OPENAI_API_KEY).toBe('HOST_SECRET');
  expect(carried[1]).toMatchObject({from:{codexHome:f.store.directory(a.id)}});
  // The same account is a plain restart: nothing is carried.
  await f.call({operation:'start',targetId:project,agent:'codex',cols:80,rows:24,resumeFrom:back.session!.id,accountId:HOST_CLI_ACCOUNT_ID});
  expect(carried).toHaveLength(2);
});
test('a switch whose conversation cannot be carried leaves the session running; a phone cannot switch',async()=>{
  const f=terminalFixture(undefined,undefined,{resume:async()=>({agent:'codex',conversationId:CODEX_THREAD}),carryConversation:()=>'missing'});
  const a=await f.store.create('codex','A',rid());const host=(await f.start()).session!,launches=f.launches.length;
  await expect(f.call({operation:'start',targetId:project,agent:'codex',cols:80,rows:24,resumeFrom:host.id,accountId:a.id})).rejects.toThrow('그대로');
  expect(f.service.runningSession(host.id)?.accountId).toBe(HOST_CLI_ACCOUNT_ID);expect(f.launches).toHaveLength(launches);
  await expect(f.service.perform({operation:'start',requestId:rid(),targetId:project,agent:'codex',cols:80,rows:24,resumeFrom:host.id,accountId:a.id},
    {owner:'remote-owner',targets:new Set([project]),deviceConsentActive:()=>true,isActive:()=>true,accountSelectionAllowed:()=>true})).rejects.toThrow('Mac');
  expect(f.service.runningSession(host.id)).toBeTruthy();
});
test('the conversation is linked, not copied: one file, found by each CLI where it looks, earlier files kept',()=>{
  if(process.platform==='win32')return;
  const {dir}=fixture(),cwd='/Users/someone/project_x',slug='-Users-someone-project-x';
  const hostClaude=join(dir,'home','.claude'),acct=join(dir,'acct'),file=join(hostClaude,'projects',slug,CLAUDE_ID+'.jsonl');
  mkdirSync(join(hostClaude,'projects',slug),{recursive:true});writeFileSync(file,'{"type":"user"}\n');
  const to={claudeConfigDir:acct};
  expect(carryCliConversation({agent:'claude',conversationId:CLAUDE_ID,cwd,from:{home:join(dir,'home')},to})).toBe('linked');
  const linked=join(acct,'projects',slug,CLAUDE_ID+'.jsonl');
  expect(lstatSync(linked).isSymbolicLink()).toBe(true);expect(readlinkSync(linked)).toBe(require('node:fs').realpathSync(file));
  expect(carryCliConversation({agent:'claude',conversationId:CLAUDE_ID,cwd,from:{home:join(dir,'home')},to})).toBe('present');
  // Onward from the account (whose file is a link) to a third: still the one original.
  const third=join(dir,'third');
  expect(carryCliConversation({agent:'claude',conversationId:CLAUDE_ID,cwd,from:to,to:{claudeConfigDir:third}})).toBe('linked');
  expect(readlinkSync(join(third,'projects',slug,CLAUDE_ID+'.jsonl'))).toBe(require('node:fs').realpathSync(file));
  // A stale copy in the destination is set aside under a name neither CLI lists, never deleted.
  const stale=join(dir,'stale');mkdirSync(join(stale,'projects',slug),{recursive:true});writeFileSync(join(stale,'projects',slug,CLAUDE_ID+'.jsonl'),'OLD');
  expect(carryCliConversation({agent:'claude',conversationId:CLAUDE_ID,cwd,from:{home:join(dir,'home')},to:{claudeConfigDir:stale},now:()=>7})).toBe('linked');
  expect(readFileSync(join(stale,'projects',slug,CLAUDE_ID+'.jsonl.replaced-7'),'utf8')).toBe('OLD');
  // Codex: same day folder under the new account's sessions/.
  const codexHome=join(dir,'cx'),day=join(codexHome,'sessions','2026','11','08'),rollout=join(day,`rollout-2026-11-08T01-45-39-${CODEX_THREAD}.jsonl`);
  mkdirSync(day,{recursive:true});writeFileSync(rollout,'{}\n');
  expect(carryCliConversation({agent:'codex',conversationId:CODEX_THREAD,cwd,from:{codexHome},to:{codexHome:join(dir,'cx2')}})).toBe('linked');
  expect(lstatSync(join(dir,'cx2','sessions','2026','11','08',`rollout-2026-11-08T01-45-39-${CODEX_THREAD}.jsonl`)).isSymbolicLink()).toBe(true);
  expect(carryCliConversation({agent:'codex',conversationId:'01a1b6e6-c38a-7703-9657-000000000000',cwd,from:{codexHome},to:{codexHome:join(dir,'cx2')}})).toBe('missing');
});
test('「이 Mac 설정 함께 쓰기」: new accounts link this Mac\'s setup; only a link to exactly this Mac\'s config is accepted',async()=>{
  if(process.platform==='win32')return;
  const {dir}=fixture(),hostCodex=join(dir,'home','.codex'),hostClaude=join(dir,'home','.claude');
  for(const d of [hostCodex,join(hostCodex,'skills'),hostClaude,join(hostClaude,'skills')])mkdirSync(d,{recursive:true,mode:0o700});
  writeFileSync(join(hostCodex,'config.toml'),'[mcp_servers.agentstoz_use]\ncommand = "x"\n',{mode:0o600});writeFileSync(join(hostCodex,'AGENTS.md'),'HOST');
  writeFileSync(join(hostClaude,'CLAUDE.md'),'HOST');writeFileSync(join(hostClaude,'settings.json'),'{}',{mode:0o600});
  writeFileSync(join(dir,'home','.claude.json'),JSON.stringify({oauthAccount:{email:'PRIVATE'},mcpServers:{agentstoz_use:{command:'x'},'bad name!':{command:'y'}}}));
  const store=new CliAccountStore(dir,{hostSetup:agent=>agent==='codex'?hostCodex:hostClaude});
  const manager=new CliAccountManager({store,executable:()=>'/fixture/cli',probe:async()=>'signed-in',env:{HOME:join(dir,'home')}});managers.push(manager);
  await manager.manage({operation:'create',agent:'codex',label:'업무',requestId:rid()});
  const codex=store.profiles('codex')[0]!,cdir=store.directory(codex.id);
  expect(codex.sharedSetup).toBe(true);expect(readlinkSync(join(cdir,'config.toml'))).toBe(join(hostCodex,'config.toml'));
  expect(readlinkSync(join(cdir,'AGENTS.md'))).toBe(join(hostCodex,'AGENTS.md'));expect(existsSync(join(cdir,'hooks.json'))).toBe(false);
  expect(manager.setupStates('codex')).toEqual({[codex.id]:'shared'});expect(normalizeCliAccountSetupStates({[codex.id]:'shared'})).toEqual({[codex.id]:'shared'});
  expect(()=>normalizeCliAccountSetupStates({[HOST_CLI_ACCOUNT_ID]:'shared'})).toThrow();
  // A link anywhere else (or a credential link) still fails closed.
  rmSync(join(cdir,'config.toml'));writeFileSync(join(dir,'evil.toml'),'',{mode:0o600});symlinkSync(join(dir,'evil.toml'),join(cdir,'config.toml'));
  expect(()=>store.directory(codex.id)).toThrow('접근 권한');rmSync(join(cdir,'config.toml'));
  // Missing items are linked at launch; Claude gets this Mac's user MCP servers through a private file, never .claude.json.
  await manager.manage({operation:'create',agent:'claude',label:'개인',requestId:rid()});
  const claude=store.profiles('claude')[0]!,kdir=store.directory(claude.id);
  const launch=await manager.launch(project,'codex',codex.id,{HOME:join(dir,'home')});
  expect(readlinkSync(join(cdir,'config.toml'))).toBe(join(hostCodex,'config.toml'));expect(launch.env.CODEX_HOME).toBe(cdir);
  const cl=await manager.launch(project,'claude',claude.id,{HOME:join(dir,'home')});
  expect(cl.args.slice(0,2)).toEqual(['--mcp-config',join(kdir,CLAUDE_SHARED_MCP_FILE)]);
  const mcp=readFileSync(join(kdir,CLAUDE_SHARED_MCP_FILE),'utf8');expect(JSON.parse(mcp)).toEqual({mcpServers:{agentstoz_use:{command:'x'}}});expect(mcp).not.toContain('PRIVATE');
  expect(lstatSync(join(kdir,CLAUDE_SHARED_MCP_FILE)).mode&0o777).toBe(0o600);expect(existsSync(join(kdir,'.claude.json'))).toBe(false);
  // Off: only the links go and earlier own copies return; on again: own copies move aside, never deleted.
  await manager.manage({operation:'setup',accountId:codex.id,shared:false,requestId:rid()});
  expect(existsSync(join(cdir,'config.toml'))).toBe(false);expect(manager.setupStates('codex')[codex.id]).toBe('own');
  writeFileSync(join(cdir,'config.toml'),'OWN',{mode:0o600});
  await manager.manage({operation:'setup',accountId:codex.id,shared:true,requestId:rid()});
  expect(readlinkSync(join(cdir,'config.toml'))).toBe(join(hostCodex,'config.toml'));expect(readFileSync(join(cdir,'.agentstoz-own-setup','config.toml'),'utf8')).toBe('OWN');
  releaseCliSharedSetup('codex',cdir,hostCodex);expect(readFileSync(join(cdir,'config.toml'),'utf8')).toBe('OWN');
  adoptCliSharedSetup('codex',cdir,hostCodex);expect(readFileSync(join(hostCodex,'config.toml'),'utf8')).toContain('agentstoz_use');
  expect(()=>normalizeCliAccountAdminRequest({operation:'setup',accountId:HOST_CLI_ACCOUNT_ID,shared:true,requestId:rid()})).toThrow();
  expect(()=>normalizeCliAccountAdminRequest({operation:'setup',accountId:codex.id,shared:'yes',requestId:rid()})).toThrow();
});
test('accounts added before shared setup keep their own setup until the person turns it on',async()=>{
  const {dir}=fixture(),hostCodex=join(dir,'home','.codex');mkdirSync(hostCodex,{recursive:true});writeFileSync(join(hostCodex,'AGENTS.md'),'HOST');
  const old=new CliAccountStore(dir);const a=await old.create('codex','예전',rid());
  const store=new CliAccountStore(dir,{hostSetup:()=>hostCodex});
  const manager=new CliAccountManager({store,executable:()=>'/fixture/cli',probe:async()=>'signed-in'});managers.push(manager);
  expect(manager.setupStates('codex')).toEqual({[a.id]:'own'});
  await manager.launch(project,'codex',a.id,{HOME:join(dir,'home')});expect(existsSync(join(store.directory(a.id),'AGENTS.md'))).toBe(false);
});
test('앱 설정: this Mac\'s default applies where a project has no own choice, and a project can follow it again',async()=>{
  const f=terminalFixture(),a=await f.store.create('codex','A',rid()),b=await f.store.create('codex','B',rid()),c=await f.store.create('claude','C',rid());
  const macId=rid();
  await f.manager.manage({operation:'mac-default',agent:'codex',accountId:a.id,requestId:macId});
  expect(f.store.selected(project,'codex')).toBe(a.id);expect(f.store.selected(other,'codex')).toBe(a.id);expect(f.store.selected(project,'claude')).toBe(HOST_CLI_ACCOUNT_ID);
  // A project's own choice, including this Mac's login, wins over the Mac default; null follows it again.
  await f.manager.manage({operation:'project',agent:'codex',targetId:project,accountId:HOST_CLI_ACCOUNT_ID,requestId:rid()});
  expect(f.store.selected(project,'codex')).toBe(HOST_CLI_ACCOUNT_ID);expect(f.store.selected(other,'codex')).toBe(a.id);
  await f.manager.manage({operation:'project',agent:'codex',targetId:project,accountId:b.id,requestId:rid()});
  expect(f.manager.defaults('codex',[project,other])).toEqual({mac:a.id,projects:{[project]:b.id,[other]:null}});
  await f.manager.manage({operation:'project',agent:'codex',targetId:project,accountId:null,requestId:rid()});
  expect(f.store.selected(project,'codex')).toBe(a.id);
  // New sessions use it; a restricted host-only launch still never inherits it.
  const started=(await f.start()).session!;expect(started.accountId).toBe(a.id);expect(f.launches.at(-1)!.env.CODEX_HOME).toBe(f.store.directory(a.id));
  // A retry of the first request cannot reverse a later change.
  await f.manager.manage({operation:'mac-default',agent:'codex',accountId:b.id,requestId:rid()});
  await f.manager.manage({operation:'mac-default',agent:'codex',accountId:a.id,requestId:macId});
  expect(f.store.macDefault('codex')).toBe(b.id);
  await expect(f.manager.manage({operation:'mac-default',agent:'codex',accountId:c.id,requestId:rid()})).rejects.toThrow('CLI');
  // Removing the account clears the Mac default with it; host-default clears it explicitly.
  await f.store.edit(b.id,null,rid(),()=>false);expect(f.store.macDefault('codex')).toBeNull();
  await f.manager.manage({operation:'mac-default',agent:'claude',accountId:c.id,requestId:rid()});
  await f.manager.manage({operation:'mac-default',agent:'claude',accountId:HOST_CLI_ACCOUNT_ID,requestId:rid()});
  expect(f.store.macDefault('claude')).toBeNull();
});
test('앱 설정: an account whose login is not confirmed cannot become a default, and the wire stays strict',async()=>{
  const {store}=fixture(),manager=new CliAccountManager({store,executable:()=>'/fixture/cli',probe:async()=>'signed-out'});managers.push(manager);
  const a=await store.create('codex','A',rid());
  await expect(manager.manage({operation:'mac-default',agent:'codex',accountId:a.id,requestId:rid()})).rejects.toThrow('공식 로그인');
  await expect(manager.manage({operation:'project',agent:'codex',targetId:project,accountId:a.id,requestId:rid()})).rejects.toThrow('공식 로그인');
  expect(store.macDefault('codex')).toBeNull();expect(store.explicit(project,'codex')).toBeNull();
  // Following this Mac again needs no login.
  await manager.manage({operation:'project',agent:'codex',targetId:project,accountId:HOST_CLI_ACCOUNT_ID,requestId:rid()});
  expect(normalizeCliAccountAdminRequest({operation:'defaults',agent:'claude',targetIds:[project]})).toEqual({operation:'defaults',agent:'claude',targetIds:[project]});
  for(const bad of [
    {operation:'defaults',agent:'codex',targetIds:[project,project]},
    {operation:'defaults',agent:'codex',targetIds:Array.from({length:257},(_,i)=>`project-${String(i).padStart(4,'0')}`)},
    {operation:'defaults',agent:'hermes',targetIds:[]},
    {operation:'defaults',agent:'codex',targetIds:['../x']},
    {operation:'mac-default',agent:'codex',accountId:'../../auth.json',requestId:rid()},
    {operation:'mac-default',agent:'codex',accountId:null,requestId:rid()},
    {operation:'mac-default',agent:'codex',accountId:a.id},
    {operation:'project',agent:'codex',targetId:'../x',accountId:null,requestId:rid()},
    {operation:'project',agent:'codex',targetId:project,requestId:rid()},
    {operation:'project',agent:'codex',targetId:project,accountId:null,requestId:rid(),env:{TOKEN:'SECRET'}},
  ])expect(()=>normalizeCliAccountAdminRequest(bad)).toThrow();
});

test('after a restart the first list checks never-checked accounts once, and a definite check settles a failed login',async()=>{
  const {store}=fixture();const a=await store.create('codex','A',rid()),b=await store.create('codex','B (복구)',rid());await store.create('agy','G',rid());
  const probed:string[]=[];let answer:'signed-in'|'signed-out'|'unknown'='signed-in';
  const manager=new CliAccountManager({store,executable:()=>'/fixture/cli',probe:async(_agent,_exe,env)=>{probed.push(String(env.CODEX_HOME));return answer;}});managers.push(manager);
  const first=await manager.manage({operation:'list',agent:'codex'});
  expect(first.slice(1).map(s=>s.authState)).toEqual(['signed-in','signed-in']);
  expect(probed.length).toBe(2);
  await manager.manage({operation:'list',agent:'codex'});expect(probed.length).toBe(2);// once per account per process
  // Antigravity's keychain unlock is a person's step: never probed on its own.
  expect((await manager.manage({operation:'list',agent:'agy'}))[1]).toMatchObject({authState:'unknown',checkedAt:null});
  // A cancelled login stays unfinished until the person checks; a definite answer then settles it either way.
  let finish!:(v:boolean)=>void;
  const login=new CliAccountManager({store,executable:()=>'/fixture/cli',probe:async()=>answer,login:()=>{const finished=new Promise<boolean>(r=>finish=r);return {finished,stop:async()=>{finish(false);await finished;}};}});managers.push(login);
  await login.manage({operation:'login',accountId:b.id,requestId:rid()});await login.manage({operation:'cancel-login',accountId:b.id,requestId:rid()});
  expect((await login.manage({operation:'list',agent:'codex'})).find(s=>s.id===b.id)).toMatchObject({loginState:'failed'});
  answer='unknown';await login.manage({operation:'check',accountId:b.id,requestId:rid()});
  expect(login.list('codex').find(s=>s.id===b.id)).toMatchObject({authState:'unknown',loginState:'failed'});
  answer='signed-out';await login.manage({operation:'check',accountId:b.id,requestId:rid()});
  expect(login.list('codex').find(s=>s.id===b.id)).toMatchObject({authState:'signed-out',loginState:'idle'});
  expect(a.id).not.toBe(b.id);
});
