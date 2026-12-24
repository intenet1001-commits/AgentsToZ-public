import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OpsRequestStore} from '../src/opsRequestStore';
import {OpsRequestHost,callerOpsRequestDispatch,opsRequestPrompt} from '../src/opsRequestHost';
import {createOpsRequestDispatch} from '../src/opsRequestDispatch';
import {createCommunityControlExecutor} from '../src/agentDialogueControl';
import {OPS_REQUEST_UNSUPPORTED_MESSAGE,normalizeOpsThreadLinks,parseOpsRequest} from '../src/opsRequestProtocol';
import {opsRequestMcpBody} from '../src/opsRequestMcp';
import {OPS_FANOUT_HEADER} from '../src/opsRequestFanout';
import type {OpsRequestMobileOrigin} from '../src/opsRequestStore';
import {OPS_WORKER_PREAPPROVED_TOOLS} from '../src/opsWorkerToolApproval';
import {OPS_ROOM_THREAD_AUTO_ROWS,opsRoomThreadAutoRows,opsRoomThreadLinks,opsRoomThreadLinksMayGrow,opsRoomThreadLive,opsRoomThreadNativeQuestion,opsRoomThreadPreview} from '../src/opsRoomThreadModel';
import type {WorkroomThreadMessage} from '../src/workroomThreadProtocol';
import type {AiTerminalSummary} from '../src/aiTerminalProtocol';
import type {OpsSentRequest} from '../src/opsSentLedgerModel';

// 2026-11-08, the person's request: an instruction from a 아젠투지 대화 room that needs real work runs at the project Workroom
// level like a 업무 스레드, keeps that project's memory, and a «make a new project and work on it» makes the project.
const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const endpoint='10000000-0000-4000-8000-000000000001',peer='10000000-0000-4000-8000-000000000002';
const origin={endpointId:peer,deviceId:'source-device',name:'1호'};
const provider={read:async()=>Buffer.alloc(32,8),create:async()=>Buffer.alloc(32,8)};
function fixture(options:{thread?:boolean}={}){
  const dir=mkdtempSync(join(tmpdir(),'atz-ops-thread-'));roots.push(dir);
  const store=new OpsRequestStore(dir,provider);
  let now=1000,permitted=true;
  const launches:{requestId:string;targetId:string;agent:string;prompt:string}[]=[];
  const opened:{threadId:string;targetId:string;agent:string;text:string;origin:unknown}[]=[];
  const deps={store,binding:()=>({scope:'profile-device-ops-binding',targetId:'registered_ops',agent:'claude' as const}),peerActive:async()=>permitted,
    start:async(input:typeof launches[number])=>{launches.push(input);return {id:'session_'+launches.length,targetId:input.targetId,agent:input.agent,state:'running',createdAt:new Date(now).toISOString(),exitCode:null,cols:100,rows:28} as AiTerminalSummary;},
    inspect:async()=>({state:'running' as const,awaitingAnswer:false}),now:()=>now,
    ...(options.thread===false?{}:{thread:async(input:typeof opened[number])=>{opened.push(input);return {label:'새 프로젝트\u0007'};}})};
  const host=new OpsRequestHost(deps),requestId=crypto.randomUUID();
  const request={kind:'ops-request',operation:'submit',requestId,text:'새 프로젝트를 만들어 랜딩 페이지를 작업해줘.'};
  return {store,host,launches,opened,requestId,request,revoke:()=>{permitted=false;},advance:(n=3000)=>{now+=n;}};
}
async function running(f:ReturnType<typeof fixture>){await f.host.receive(f.request,origin);await f.host.tick();return f.launches[0]!;}

test('the threads command parses on its own and its links are read strictly',()=>{
  expect(parseOpsRequest({kind:'ops-request',operation:'threads',requestId:crypto.randomUUID()}).operation).toBe('threads');
  expect(()=>parseOpsRequest({kind:'ops-request',operation:'threads',requestId:crypto.randomUUID(),text:'x'})).toThrow(OPS_REQUEST_UNSUPPORTED_MESSAGE);
  const link={threadId:'ops-'+'a'.repeat(40),targetId:'project_1',label:'랜딩',createdAt:5};
  expect(normalizeOpsThreadLinks([link])).toEqual([link]);
  for(const bad of [[{...link,extra:1}],[{...link,label:'a\u0007'}],[{...link,threadId:'x'}],Array(5).fill(link),'nope'])
    expect(()=>normalizeOpsThreadLinks(bad)).toThrow();
});

test('only the task\'s own live worker opens a thread; the same project is the same thread; four at most',async()=>{
  const f=fixture();const launch=await running(f);
  const ask=(portId:string,callerSessionId:string|null='session_1')=>f.host.startThread({requestId:f.requestId,portId,text:'랜딩 페이지를 만들어 주세요.',callerSessionId});
  await expect(ask('project_1',null)).rejects.toThrow('워크룸에서만');
  await expect(ask('project_1','session_9')).rejects.toThrow('워크룸에서만');
  await expect(f.host.startThread({requestId:crypto.randomUUID(),portId:'project_1',text:'x',callerSessionId:'session_1'})).rejects.toThrow('워크룸에서만');
  await expect(ask('../etc')).rejects.toThrow('프로젝트 ID');
  const first=await ask('project_1');
  expect(first.thread.threadId).toMatch(/^ops-[0-9a-f]{40}$/);expect(first.thread.label).toBe('새 프로젝트 ');
  expect(f.opened[0]).toMatchObject({threadId:first.thread.threadId,targetId:'project_1',agent:'claude',origin:{endpointId:peer,deviceId:'source-device'}});
  // A retry opens nothing new: the same ID reaches the thread service, which admits it once, and one link is kept.
  const again=await ask('project_1');
  expect(again.thread.threadId).toBe(first.thread.threadId);expect(f.opened[1]!.threadId).toBe(first.thread.threadId);expect(again.threads).toHaveLength(1);
  for(const p of ['project_2','project_3','project_4'])await ask(p);
  await expect(ask('project_5')).rejects.toThrow('4개');
  expect(launch.prompt).toContain('agentstoz_use_start_ops_thread');
});

test('a thread is not opened after the task finished or once the sender left the community',async()=>{
  const f=fixture();const launch=await running(f);
  f.revoke();
  await expect(f.host.startThread({requestId:f.requestId,portId:'project_1',text:'x',callerSessionId:'session_1'})).rejects.toThrow('커뮤니티');
  expect(f.opened).toHaveLength(0);
  const g=fixture();const l=await running(g);
  await g.host.complete({requestId:g.requestId,capability:l.prompt.match(/capability=([a-f0-9]{64})/)![1]!,state:'completed',result:'끝',evidence:'근거'});
  await expect(g.host.startThread({requestId:g.requestId,portId:'project_1',text:'x',callerSessionId:'session_1'})).rejects.toThrow('워크룸에서만');
  expect(launch).toBeTruthy();
});

test('a Mac without the thread route says so instead of pretending',async()=>{
  const f=fixture({thread:false});await running(f);
  await expect(f.host.startThread({requestId:f.requestId,portId:'project_1',text:'x',callerSessionId:'session_1'})).rejects.toThrow('업무 스레드로 넘기지 못합니다');
});

test('the sender reads the links of its own task only; threads is never a submission',async()=>{
  const f=fixture();await running(f);
  const {thread}=await f.host.startThread({requestId:f.requestId,portId:'project_1',text:'x',callerSessionId:'session_1'});
  const read=await f.host.threadsOf({kind:'ops-request',operation:'threads',requestId:f.requestId},origin);
  expect(read.threads).toEqual([thread]);
  await expect(f.host.threadsOf({kind:'ops-request',operation:'threads',requestId:f.requestId},{...origin,deviceId:'other-device'})).rejects.toThrow('찾지 못했습니다');
  await expect(f.host.receive({kind:'ops-request',operation:'threads',requestId:f.requestId},origin)).rejects.toThrow(OPS_REQUEST_UNSUPPORTED_MESSAGE);
});

test('the worker is told to hand project work over; a question to every OPS stays read-only',async()=>{
  const f=fixture();const launch=await running(f);
  expect(launch.prompt).toContain(`agentstoz_use_start_ops_thread(requestId=${f.requestId}`);
  // 2026-12-11: a new project is proposed in the result, never created by a worker another device started (row J).
  expect(launch.prompt).not.toContain('agentstoz_use_create_project');
  expect(launch.prompt).toContain('직접 만들지 말고');expect(launch.prompt).toContain('result에 제안으로');
  for(const tool of launch.prompt.match(/agentstoz_use_[a-z_]+/g)!)expect((OPS_WORKER_PREAPPROVED_TOOLS as readonly string[]).includes(tool)).toBe(true);
  const row=(await f.store.list(null))[0]!;
  const asked=opsRequestPrompt({...row,text:OPS_FANOUT_HEADER+'지금 무엇을 하고 있나요?'});
  expect(asked).not.toContain('agentstoz_use_start_ops_thread');expect(asked).not.toContain('agentstoz_use_create_project');
  // A phone task cannot open a thread (startThread refuses it), so its worker is not sent there to be refused twice.
  const phone:OpsRequestMobileOrigin={kind:'mobile',profileId:'p',communityId:'c',enrollmentId:'e',deviceId:'phone',keyEpoch:1,
    operationPublicKey:'k',initialUseId:'u',receiptOwner:'o',name:'휴대폰'};
  const fromPhone=opsRequestPrompt({...row,origin:phone});
  expect(fromPhone).not.toContain('agentstoz_use_start_ops_thread');expect(fromPhone).not.toContain('agentstoz_use_create_project');
  expect(fromPhone).toContain('agentstoz_use_complete_ops_request');
});

test('MCP: start_ops_thread is local and bound to the calling Workroom; get_ops_request_threads asks the receiver',async()=>{
  const f=fixture();await running(f);
  expect(()=>opsRequestMcpBody('agentstoz_use_start_ops_thread',{requestId:f.requestId,portId:'project_1',text:'x',bypass:true})).toThrow();
  expect(()=>opsRequestMcpBody('agentstoz_use_start_ops_thread',{requestId:f.requestId,portId:'project_1',text:'x',agent:'gpt'})).toThrow();
  const deps={devices:async()=>({inside:true,devices:[{endpointId:endpoint,deviceId:'receiver',displayName:'2호',kind:'ops' as const}]}),
    call:async()=>{throw Error('a local call must not reach another device');}};
  // Called from the worker's own Workroom: allowed. From anywhere else (no caller, the app screen): refused.
  const worker=callerOpsRequestDispatch(f.host,deps,'session_1');
  const opened=await worker({operation:'thread',requestId:f.requestId,portId:'project_1',text:'랜딩 페이지'});
  expect((opened.thread as {targetId:string}).targetId).toBe('project_1');
  await expect(callerOpsRequestDispatch(f.host,deps,null)({operation:'thread',requestId:f.requestId,portId:'project_2',text:'x'})).rejects.toThrow('워크룸에서만');
  await expect(createOpsRequestDispatch({host:f.host,...deps})({operation:'thread',requestId:f.requestId,portId:'project_2',text:'x'})).rejects.toThrow('워크룸에서만');
});

test('the room reads links through the receiver\'s executor; an older receiver simply has none',async()=>{
  const f=fixture();await running(f);
  await f.host.startThread({requestId:f.requestId,portId:'project_1',text:'x',callerSessionId:'session_1'});
  const execute=createCommunityControlExecutor({terminal:async()=>{throw Error('not used');},workspace:async()=>({}),projects:async()=>({projects:[],opsTargetId:'registered_ops',deviceName:'2호'}),
    opsRequest:(request,from)=>f.host.receive(request,{...from,endpointId:from.endpointId!}),
    opsThreads:(request,from)=>f.host.threadsOf(request,{...from,endpointId:from.endpointId!})});
  const sent:Record<string,unknown>[]=[];
  const dispatch=createOpsRequestDispatch({host:f.host,devices:async()=>({inside:true,devices:[{endpointId:endpoint,deviceId:'receiver',displayName:'2호',kind:'ops'}]}),
    call:async(_e,request)=>{sent.push(request);return {ok:true,body:await execute(request,origin)};}});
  const read=await dispatch({operation:'threads',endpointId:endpoint,requestId:f.requestId});
  expect(sent).toEqual([{kind:'ops-request',operation:'threads',requestId:f.requestId}]);
  expect(read).toMatchObject({requestId:f.requestId,supported:true});expect((read.threads as unknown[])).toHaveLength(1);
  // The links are never inside a receipt: an older sender's receipt reader refuses unknown keys.
  const status=await dispatch({operation:'status',endpointId:endpoint,requestId:f.requestId});
  expect(JSON.stringify(status)).not.toContain('threads');
  // A receiver before threads: its parser answers the unsupported sentence; the room shows no threads, no error.
  const old=createOpsRequestDispatch({host:f.host,devices:async()=>({inside:true,devices:[{endpointId:endpoint,deviceId:'receiver',displayName:'2호',kind:'ops'}]}),
    call:async()=>({ok:false,error:OPS_REQUEST_UNSUPPORTED_MESSAGE})});
  expect(await old({operation:'threads',endpointId:endpoint,requestId:f.requestId})).toMatchObject({threads:[],supported:false});
  const executorWithout=createCommunityControlExecutor({terminal:async()=>({}),workspace:async()=>({}),projects:async()=>({projects:[],opsTargetId:null,deviceName:'x'}),opsRequest:async()=>({})});
  await expect(executorWithout({kind:'ops-request',operation:'threads',requestId:f.requestId},origin)).rejects.toThrow(OPS_REQUEST_UNSUPPORTED_MESSAGE);
});

test('the room follows a bounded number of tasks and stops reading a thread once it has an outcome',()=>{
  const now=10*24*3600_000;
  const row=(i:number,state:string,age=0)=>({kind:'request',requestId:'r'+i,endpointId:endpoint,deviceId:'d',displayName:'2호',text:'t',createdAt:now-age,updatedAt:now,
    receipt:{version:1,requestId:'r'+i,state,createdAt:now,updatedAt:now}}) as unknown as OpsSentRequest;
  const rows=[row(0,'completed',30*24*3600_000),...Array.from({length:8},(_,i)=>row(i+1,i%2?'completed':'queued'))];
  const auto=opsRoomThreadAutoRows(rows,now);
  expect(auto.size).toBeLessThanOrEqual(OPS_ROOM_THREAD_AUTO_ROWS);expect(auto.has('r0')).toBe(false);expect(auto.has('r1')).toBe(false);expect(auto.has('r8')).toBe(true);
  expect(opsRoomThreadLinksMayGrow(row(1,'running'))).toBe(true);expect(opsRoomThreadLinksMayGrow(row(1,'completed'))).toBe(false);
  for(const s of ['starting','running','needs-answer','unknown'] as const)expect(opsRoomThreadLive(s)).toBe(true);
  for(const s of ['completed','failed','closed'] as const)expect(opsRoomThreadLive(s)).toBe(false);
  const m=(seq:number)=>({id:'m'+seq,seq,role:'assistant' as const,kind:'progress' as const,text:'p'+seq,at:'',delivery:'recorded' as const});
  expect(opsRoomThreadPreview([m(5),m(1),m(3),m(4)]).map(x=>x.seq)).toEqual([3,4,5]);
  expect(()=>opsRoomThreadLinks({requestId:'other',threads:[]},'r1')).toThrow();
  expect(opsRoomThreadLinks({requestId:'r1',threads:[],supported:false},'r1')).toEqual({threads:[],supported:false});
});

test('the room shows the links in each task row and replies through the thread route, never a new task',()=>{
  const root=join(import.meta.dir,'..');
  const room=readFileSync(join(root,'src/AgentsToZRoomsApp.tsx'),'utf8'),card=readFileSync(join(root,'src/OpsRoomThreads.tsx'),'utf8');
  expect(room).toContain('<OpsRequestThreads endpointId={endpointId} deviceName={deviceName} requestId={row.requestId}');
  expect(card).toContain("request:{operation:'threads',endpointId,requestId}");
  expect(card).toContain("call('workroom.threads.reply',{threadId:link.threadId,text,expectedRevision:thread.revision},id)");
  expect(card).not.toContain("operation:'submit'");
  // The rooms window may open the 업무 스레드 window.
  expect(readFileSync(join(root,'src-tauri/src/threads_window.rs'),'utf8')).toContain('label==crate::rooms_window::LABEL');
});

test('a CLI choice screen (a new folder\'s trust menu) is answered on that Mac, not by a typed reply',()=>{
  const at=new Date(0).toISOString();
  const msg=(seq:number,role:WorkroomThreadMessage['role'],kind:WorkroomThreadMessage['kind'],id=`m${seq}`):WorkroomThreadMessage=>({id,seq,role,kind,text:'x',at,delivery:'recorded'});
  const thread={state:'needs-answer' as const,sessionId:'s1'};
  const screen=[msg(1,'user','request'),msg(2,'system','question')];
  expect(opsRoomThreadNativeQuestion(thread,screen)).toBe(true);
  // The AI's own question is answered in the card as before.
  expect(opsRoomThreadNativeQuestion(thread,[msg(1,'user','request'),msg(2,'assistant','question')])).toBe(false);
  // A later AI question replaces the screen; the session's exit ends it; a thread that moved on is not waiting.
  expect(opsRoomThreadNativeQuestion(thread,[...screen,msg(3,'assistant','question')])).toBe(false);
  expect(opsRoomThreadNativeQuestion(thread,[...screen,msg(3,'system','notice','exit_s1')])).toBe(false);
  expect(opsRoomThreadNativeQuestion(thread,[...screen,msg(3,'system','notice','exit_other')])).toBe(true);
  expect(opsRoomThreadNativeQuestion({...thread,state:'running'},screen)).toBe(false);
  // Order is by seq, not by array position.
  expect(opsRoomThreadNativeQuestion(thread,[msg(3,'assistant','question'),...screen])).toBe(false);
  // The card shows where to answer instead of a box that would be refused.
  const card=readFileSync(join(import.meta.dir,'..','src/OpsRoomThreads.tsx'),'utf8');
  expect(card).toContain('data-testid="rooms-thread-native"');
  expect(card).toContain('thread&&!native&&opsRoomThreadReplyable(thread.state)');
});
