import {afterEach,expect,test} from 'bun:test';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createManagedSessionControl,createManagedSessionRequestLedger,ManagedSessionControlError,type ManagedSessionPublicRow,type SessionEffect} from '../src/managedSessionControl';
import {MANAGED_SESSION_ACTION_TOOL,MANAGED_SESSION_FOLLOWUP_TOOL,parseManagedSessionAction,type ManagedSessionRequestClaim} from '../src/managedSessionControlProtocol';
import {createExternalOpsMcpHandler,issueExternalOpsGrant,readExternalOpsGrant,revokeExternalOpsGrant} from '../src/externalOpsMcp';
import type {LiveDesktopTurn} from '../src/liveDesktopComposer';
import {ManagedSessionFollowup} from '../src/managedSessionFollowup';
import {WorkroomConversationJournal} from '../src/workroomConversationJournal';
import {LiveExternalInputBlocked} from '../src/liveExternalInput';
import {performManagedExternalWrite,type ManagedExternalWrite} from '../src/managedSessionExternalWrite';
import type {ComputerCallerHost} from '../src/computerUseCallerHost';

const sessionNumber='atzs_'+'b'.repeat(32);
const row:ManagedSessionPublicRow={sessionNumber,agent:'codex',title:'Test chat',surface:'codex-app',state:'idle',instruct:true,interrupt:true,
  sendTool:MANAGED_SESSION_ACTION_TOOL};
const temporarily:string[]=[];
afterEach(()=>{for(const root of temporarily.splice(0))rmSync(root,{recursive:true,force:true});});
function fixture(){
  const root=mkdtempSync(join(tmpdir(),'managed-session-control-'));temporarily.push(root);
  const file=join(root,'control.sqlite');
  return {root,file,call:createManagedSessionControl(file)};
}

test('one request is reserved before dispatch, survives restart and is confined to its project and grant',async()=>{
  const {call,file}=fixture(),requestId=randomUUID();
  let delivered=0,active=true,unblock!:()=>void;
  const blocked=new Promise<void>(resolve=>{unblock=resolve;});
  const ctx={scope:'connection-A',projectId:'project-one',projectName:'Project One',active:()=>active,
    inspect:async()=>({sessions:[row],truncated:false}),
    apply:async():Promise<SessionEffect>=>{delivered++;await blocked;return 'written';}};
  expect(await call({operation:'status',sessionNumber},ctx)).toMatchObject({sessions:[row]});
  const input=parseManagedSessionAction({operation:'instruct',sessionNumber,requestId,instruction:'Disposable QA text'});
  const pending=call(input,ctx);
  expect(await call(input,ctx)).toMatchObject({state:'unknown'});
  const receipt={operation:'receipt' as const,requestId};
  await expect(call(receipt,{...ctx,scope:'connection-B'})).rejects.toThrow('no receipt');
  await expect(call(receipt,{...ctx,projectId:'project-two'})).rejects.toThrow('no receipt');
  await expect(call({...input,operation:'interrupt',sessionNumber,requestId},ctx)).rejects.toThrow('different session operation');
  unblock();expect(await pending).toMatchObject({state:'written'});
  const reopened=createManagedSessionControl(file);
  expect(await reopened(receipt,ctx)).toMatchObject({state:'written'});
  expect(await reopened(input,ctx)).toMatchObject({state:'written'});
  expect(delivered).toBe(1);
  active=false;
  await expect(reopened(receipt,ctx)).rejects.toThrow('connection has ended');
});

test('a verified pre-write refusal survives retry and an ambiguous transport is never replayed',async()=>{
  const {call}=fixture();
  let written=0;
  const ctx={scope:'local',projectId:'project-one',projectName:'One',active:()=>true,inspect:async()=>({sessions:[],truncated:true}),
    apply:async()=>{written++;throw new Error('connection lost after dispatch');}};
  await expect(call({operation:'status',sessionNumber},ctx)).rejects.toThrow('partial inventory');
  const operation={operation:'interrupt' as const,sessionNumber,requestId:randomUUID()};
  expect(await call(operation,ctx)).toMatchObject({state:'unknown'});
  expect(await call(operation,ctx)).toMatchObject({state:'unknown'});
  expect(written).toBe(1);
  const refused={...operation,requestId:randomUUID()};
  expect(await call(refused,{...ctx,apply:async()=>{throw new ManagedSessionControlError('session changed');}})).toMatchObject({state:'not-sent'});
  expect(await call(refused,ctx)).toMatchObject({state:'not-sent'});
  expect(written).toBe(1);
});

// Both session tools reach the same conversations. One request ID must not send twice through them.
function sharedLedger(){
  const {root,file,call}=fixture();
  const journal=new WorkroomConversationJournal(root);
  const ledger=createManagedSessionRequestLedger(file);
  const owner='d'.repeat(64);
  const followup=new ManagedSessionFollowup(()=>journal,Date.now,{
    read:(user,id)=>ledger.read('local:'+user,id),claim:(user,claim)=>ledger.claim('local:'+user,claim)});
  let sent=0,applied=0;
  const submit=async():Promise<LiveDesktopTurn>=>{sent++;return {read:()=>({accepted:true,completed:false,output:''}),dispose(){}};};
  const follow=(input:Parameters<ManagedSessionFollowup['perform']>[3],projectId='project-one')=>
    followup.perform(owner,projectId,'checkout',input,()=>true,submit);
  const ctx={scope:'local:'+owner,projectId:'project-one',projectName:'One',active:()=>true,
    inspect:async()=>({sessions:[row],truncated:false}),
    apply:async():Promise<SessionEffect>=>{applied++;return 'written';},
    foreign:async(claim:ManagedSessionRequestClaim):Promise<SessionEffect>=>{
      const receipt=follow({operation:'result',sessionNumber:claim.sessionNumber,requestId:claim.requestId},claim.projectId);
      return receipt.state==='blocked'?'not-sent':receipt.state==='completed'||receipt.accepted?'written':'unknown';
    }};
  return {call,ctx,follow,counts:()=>({sent,applied}),close:()=>{followup.dispose();journal.close();}};
}

test('a request ID retried through the other session tool returns the original receipt and is never sent again',async()=>{
  const {call,ctx,follow,counts,close}=sharedLedger();
  try{
    const text='Run the checks.';
    const first=randomUUID();
    expect(follow({operation:'send',sessionNumber,requestId:first,text})).toMatchObject({state:'submitting'});
    await Bun.sleep(5);
    const instruct={operation:'instruct' as const,sessionNumber,requestId:first,instruction:text+'\n'};
    expect(await call(instruct,ctx)).toMatchObject({requestId:first,state:'written',originalTool:MANAGED_SESSION_FOLLOWUP_TOOL});
    expect(await call({operation:'receipt',requestId:first},ctx)).toMatchObject({state:'written',originalTool:MANAGED_SESSION_FOLLOWUP_TOOL});
    expect(counts()).toEqual({sent:1,applied:0});

    const second=randomUUID();
    expect(await call({...instruct,requestId:second},ctx)).toMatchObject({state:'written'});
    const original={requestId:second,sessionNumber,state:'unknown',accepted:true,originalTool:MANAGED_SESSION_ACTION_TOOL};
    expect(follow({operation:'send',sessionNumber,requestId:second,text})).toMatchObject(original);
    expect(follow({operation:'result',sessionNumber,requestId:second})).toMatchObject(original);
    expect(follow({operation:'send',sessionNumber,requestId:second.toUpperCase(),text})).toMatchObject(original);
    expect(counts()).toEqual({sent:1,applied:1});
  }finally{close();}
});

test('a request ID reused for a different session, instruction or project is refused by both tools',async()=>{
  const {call,ctx,follow,counts,close}=sharedLedger();
  try{
    const other='atzs_'+'c'.repeat(32),text='Run the checks.';
    const viaFollowup=randomUUID(),viaAction=randomUUID();
    follow({operation:'send',sessionNumber,requestId:viaFollowup,text});
    const instruct={operation:'instruct' as const,sessionNumber,requestId:viaAction,instruction:text};
    expect(await call(instruct,ctx)).toMatchObject({state:'written'});
    for(const reused of [{...instruct,requestId:viaFollowup,sessionNumber:other},{...instruct,requestId:viaFollowup,instruction:'Other text'}])
      await expect(call(reused,ctx)).rejects.toThrow('different session operation');
    await expect(call({operation:'interrupt',sessionNumber,requestId:viaFollowup},ctx)).rejects.toThrow('different session operation');
    await expect(call(instruct,{...ctx,projectId:'project-two'})).rejects.toThrow('different session operation');
    await expect(call({...instruct,requestId:viaFollowup},{...ctx,projectId:'project-two'})).rejects.toThrow('different session operation');
    expect(()=>follow({operation:'send',sessionNumber:other,requestId:viaAction,text})).toThrow('같은 요청 ID');
    expect(()=>follow({operation:'send',sessionNumber,requestId:viaAction,text:'Other text'})).toThrow('같은 요청 ID');
    expect(()=>follow({operation:'send',sessionNumber,requestId:viaAction,text},'project-two')).toThrow('같은 요청 ID');
    expect(()=>follow({operation:'send',sessionNumber,requestId:viaFollowup,text},'project-two')).toThrow('같은 요청 ID');
    expect(()=>follow({operation:'result',sessionNumber,requestId:viaAction},'project-two')).toThrow('요청 기록이 없습니다');
    await expect(call({operation:'receipt',requestId:viaFollowup},{...ctx,projectId:'project-two'})).rejects.toThrow('no receipt');
    await Bun.sleep(5);
    expect(counts()).toEqual({sent:1,applied:1});
  }finally{close();}
});

test('the external HTTP MCP tool is opt-in, project-bound, and revoked before its pending effect',async()=>{
  const {root}=fixture(),host='mcp.test.example.com';
  const old=issueExternalOpsGrant(root,host,'profile');
  const project={projectId:'project-one',identity:'a'.repeat(64)};
  let unblock!:()=>void,enter!:()=>void;
  const blocked=new Promise<void>(resolve=>{unblock=resolve;});
  const entered=new Promise<void>(resolve=>{enter=resolve;});
  const calls:string[]=[];
  const fetchMcp=createExternalOpsMcpHandler({grant:()=>readExternalOpsGrant(root),isCurrent:()=>true,actions:{
    async list(){return [];},async ask(){return {};},async result(){return {};},
    async session(_scope,bound,input,active){
      expect(bound).toEqual(project);
      if(input.operation==='instruct'){enter();await blocked;}
      if(await active())calls.push(input.operation);
      return {sessions:[row]};
    },
  }});
  const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:fetchMcp});
  const request=(token:string,method:string,params:object={})=>fetch(`http://127.0.0.1:${server.port}/mcp`,{
    method:'POST',headers:{host,'content-type':'application/json',authorization:`Bearer ${token}`},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),
  });
  const run=(token:string,args:object)=>request(token,'tools/call',{name:'project_sessions',arguments:args});
  try{
    const prior=await (await request(old.token,'tools/list')).json() as any;
    expect(prior.result.tools.map((tool:{name:string})=>tool.name)).not.toContain('project_sessions');
    expect((await (await run(old.token,{operation:'list'})).json() as any).result.isError).toBe(true);
    const {token}=issueExternalOpsGrant(root,host,'profile',project);
    const tools=await (await request(token,'tools/list')).json() as any;
    expect(tools.result.tools.map((tool:{name:string})=>tool.name)).toContain('project_sessions');
    expect((await (await run(token,{operation:'list',projectId:'other-project'})).json() as any).result.isError).toBe(true);
    expect((await (await run(token,{operation:'list'})).json() as any).result.isError).toBeUndefined();
    const pending=run(token,{operation:'instruct',sessionNumber,requestId:randomUUID(),instruction:'QA'});
    await entered;
    revokeExternalOpsGrant(root);unblock();
    expect((await pending).status).toBe(401);
    expect(calls).toEqual(['list']);
  }finally{unblock();server.stop(true);}
},10_000);

test('a grant that ends during a call lists no tools and gives the session a synchronous fence',async()=>{
  const {root}=fixture(),host='mcp.test.example.com';
  const project={projectId:'project-one',identity:'a'.repeat(64)};
  const {token}=issueExternalOpsGrant(root,host,'profile',project);
  let reads=0,stored=true,bound=true,inside:(()=>boolean)|undefined;
  const fetchMcp=createExternalOpsMcpHandler({
    // The first read authenticates the request. A later read sees whether the stored grant still exists.
    grant:async()=>reads++===0||stored?readExternalOpsGrant(root):null,
    isCurrent:()=>bound,
    actions:{async list(){return [];},async ask(){return {};},async result(){return {};},
      async session(_scope,_bound,_input,active,sync,peer){
        expect(await active()).toBe(true);expect(sync()).toBe(true);
        // The host traces this loopback peer to the calling app before any write into another app.
        expect(peer?.address).toBe('127.0.0.1');expect(peer?.port).toBeGreaterThan(0);
        bound=false;inside=sync;
        return {sessions:[row]};
      }},
  });
  const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:fetchMcp});
  const request=(method:string,params:object={})=>fetch(`http://127.0.0.1:${server.port}/mcp`,{
    method:'POST',headers:{host,'content-type':'application/json',authorization:`Bearer ${token}`},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),
  });
  try{
    stored=false;
    expect((await request('tools/list')).status).toBe(401);
    reads=0;stored=true;
    expect((await request('tools/list')).status).toBe(200);
    expect((await request('tools/call',{name:'project_sessions',arguments:{operation:'list'}})).status).toBe(401);
    expect(inside?.()).toBe(false);
  }finally{server.stop(true);}
},10_000);

// The session action tool, local or through an external MCP connection, enters another app only through the
// follow-up tool's gates (src/managedSessionExternalWrite.ts).
function gateFixture(host:ComputerCallerHost,approval:'approved'|'refused'|'stale'='approved'){
  const seen={writes:[] as unknown[],authorized:0,released:0,verified:[] as boolean[]};
  const deps={live:()=>true,caller:async()=>host,
    authorizeOrca:async(allowed:()=>boolean)=>{
      expect(allowed()).toBe(true);seen.authorized++;
      if(approval==='refused')throw new LiveExternalInputBlocked('Orca is not approved.');
      return {verify:async()=>approval==='approved',release:()=>{seen.released++;}};
    }};
  const write=(bundleId:string,orca=false):ManagedExternalWrite=>({bundleId,orca,
    async write(options,verify){seen.writes.push(options);if(verify)seen.verified.push(await verify());return 'written';}});
  return {seen,run:(bundleId:string,orca=false)=>performManagedExternalWrite(deps,write(bundleId,orca))};
}

test('a write into another app needs a caller traced to its host app',async()=>{
  for(const host of [{state:'unknown',reason:'peer-ambiguous'},{state:'unknown',reason:'origin-missing'}] as ComputerCallerHost[]){
    const {seen,run}=gateFixture(host);
    expect(await run('com.openai.codex')).toBe('not-sent');
    expect(await run('com.stablyai.orca',true)).toBe('not-sent');
    expect(seen).toMatchObject({writes:[],authorized:0});
  }
});

test('a write never enters the app that hosts its caller',async()=>{
  const {seen,run}=gateFixture({state:'known',bundleIds:['com.vooy.app','COM.OPENAI.CODEX']});
  expect(await run('com.openai.codex')).toBe('not-sent');
  expect(await run('com.vooy.app')).toBe('not-sent');
  expect(seen.writes).toEqual([]);
  expect(await run('com.anthropic.claudefordesktop')).toBe('written');
});

test('a write never configures the target app',async()=>{
  const {seen,run}=gateFixture({state:'known',bundleIds:['com.vooy.app']});
  expect(await run('com.openai.codex')).toBe('written');
  expect(seen.writes).toEqual([{configure:false}]);
});

test('an Orca write needs Control approval of the Orca app for local and external callers alike',async()=>{
  for(const approval of ['refused','stale'] as const){
    const {seen,run}=gateFixture({state:'known',bundleIds:['com.vooy.app']},approval);
    expect(await run('com.stablyai.orca',true)).toBe('not-sent');
    expect(seen).toMatchObject({writes:[],authorized:1,released:approval==='stale'?1:0});
  }
  const {seen,run}=gateFixture({state:'known',bundleIds:[]});
  expect(await run('com.stablyai.orca',true)).toBe('written');
  expect(seen).toMatchObject({writes:[{configure:false}],verified:[true],authorized:1,released:1});
  expect(await gateFixture({state:'known',bundleIds:['com.stablyai.orca']}).run('com.stablyai.orca',true)).toBe('not-sent');
});

test('only operation-specific fields, opaque numbers, and plain-text instructions are accepted',()=>{
  const input={operation:'instruct' as const,sessionNumber,requestId:randomUUID(),instruction:'Compile the fixture\nThen report status.'};
  expect(parseManagedSessionAction(input)).toEqual(input);
  for(const instruction of ['/clear','!quit','text\x1b','text\r','text\t','한'.repeat(1500)])
    expect(()=>parseManagedSessionAction({...input,instruction})).toThrow();
  expect(()=>parseManagedSessionAction({...input,sessionNumber:'other/provider-session'})).toThrow();
  expect(()=>parseManagedSessionAction({...input,argv:['another','process']})).toThrow();
});
