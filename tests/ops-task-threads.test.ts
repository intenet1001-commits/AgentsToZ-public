import {afterEach,expect,test} from 'bun:test';
import {chmodSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OpsRequestStore} from '../src/opsRequestStore';
import {OpsRequestHost,opsTaskThreadId,opsTaskThreadView,type OpsTaskMirror} from '../src/opsRequestHost';
import {OPS_FANOUT_HEADER} from '../src/opsRequestFanout';
import {OPS_EXTERNAL_QUESTION_ACCESS} from '../src/opsRequestProtocol';
import {seniorPostText} from '../src/communitySeniorLease';
import {WorkroomThreadStore} from '../src/workroomThreadStore';
import {WorkroomThreadService,type WorkroomThreadDependencies} from '../src/workroomThreadService';
import {OPS_TASK_THREAD_PREFIX} from '../src/workroomThreadProtocol';
import {opsProjectFirst} from '../src/workroomProjectMention';
import type {AiTerminalSummary} from '../src/aiTerminalProtocol';

// 2026-12-21, the person's request: «reports belong in the 업무 스레드 — the work runs in Workrooms or other agents, and the report
// and the follow-up instructions happen here». Every task this Mac's OPS runs is also this Mac's own thread under the OPS project.
const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const origin={endpointId:'10000000-0000-4000-8000-000000000002',deviceId:'source-device',name:'3호-회사'};
const provider={read:async()=>Buffer.alloc(32,8),create:async()=>Buffer.alloc(32,8)};

function opsFixture(mirror?:Partial<OpsTaskMirror>){
  const dir=mkdtempSync(join(tmpdir(),'atz-ops-task-thread-'));roots.push(dir);
  let now=1000,state:'running'|'exited'='running';
  const calls:{kind:string;input:any}[]=[];
  const full:OpsTaskMirror={
    started:async input=>{calls.push({kind:'started',input});},
    result:async input=>{calls.push({kind:'result',input});},
    settled:async input=>{calls.push({kind:'settled',input});},
    ...mirror,
  };
  const host=new OpsRequestHost({store:new OpsRequestStore(dir,provider),binding:()=>({scope:'scope-1',targetId:'registered_ops',agent:'codex' as const}),peerActive:async()=>true,
    start:async input=>({id:'session_ops_1',targetId:input.targetId,agent:input.agent,state:'running',createdAt:new Date(now).toISOString(),exitCode:null,cols:100,rows:28} as AiTerminalSummary),
    inspect:async()=>({state,awaitingAnswer:false}),now:()=>now,mirror:full});
  return {host,calls,exit:()=>{state='exited';},advance:(n:number)=>{now+=n;}};
}
const settle=()=>new Promise(resolve=>setTimeout(resolve,5));

test('a task this OPS runs is mirrored once it runs, with the sender\'s own text and never the worker\'s capability',async()=>{
  const f=opsFixture(),requestId=crypto.randomUUID(),text='QR 연결 상태를 점검하고 보고해 주세요.\n두 번째 줄';
  await f.host.receive({kind:'ops-request',operation:'submit',requestId,text},origin);
  expect(f.calls).toEqual([]);
  await f.host.tick();
  expect(f.calls.map(c=>c.kind)).toEqual(['started']);
  const {input}=f.calls[0]!;
  expect(input.threadId).toMatch(new RegExp('^'+OPS_TASK_THREAD_PREFIX+'[0-9a-f]{40}$'));
  expect(input.threadId).toBe(opsTaskThreadId(input.row.id));
  expect(input.session.id).toBe('session_ops_1');
  expect(input.view).toMatchObject({title:'OPS · QR 연결 상태를 점검하고 보고해 주세요.',text,from:'3호-회사'});
  expect(input.view.notice).toContain('「3호-회사」에서 이 Mac의 OPS에 맡긴 작업');
  expect(JSON.stringify(input.view)).not.toContain(input.row.token);
});

test('the submitted (redacted) result is posted after the receipt is durable, and a retried submission posts the same thread',async()=>{
  const f=opsFixture(),requestId=crypto.randomUUID();
  await f.host.receive({kind:'ops-request',operation:'submit',requestId,text:'보고해 주세요.'},origin);await f.host.tick();
  const token=f.calls[0]!.input.row.token as string;
  const receipt=await f.host.complete({requestId,capability:token,state:'completed',result:'정상입니다. api_key=abc123',evidence:'read_project_git'});
  expect(receipt.state).toBe('completed');
  const posted=f.calls.filter(c=>c.kind==='result');
  expect(posted).toHaveLength(1);
  expect(posted[0]!.input.threadId).toBe(f.calls[0]!.input.threadId);
  expect(posted[0]!.input.row.receipt.result).toBe('정상입니다. api_key=[redacted]');
  await f.host.complete({requestId,capability:token,state:'completed',result:'정상입니다. api_key=abc123',evidence:'read_project_git'});
  expect(f.calls.filter(c=>c.kind==='result').map(c=>c.input.threadId)).toEqual([posted[0]!.input.threadId,posted[0]!.input.threadId]);
  expect(f.calls.some(c=>c.kind==='settled')).toBe(false);
});

test('a worker that ends without a result is noted on its thread once; a mirror that fails never touches the task',async()=>{
  const f=opsFixture({started:async()=>{throw Error('journal locked');}}),requestId=crypto.randomUUID();
  await f.host.receive({kind:'ops-request',operation:'submit',requestId,text:'작업해 주세요.'},origin);
  await f.host.tick();
  expect((await f.host.readReceivedReceipt(requestId,origin.deviceId)).state).toBe('running');
  f.exit();f.advance(3000);await f.host.tick();await settle();
  const settled=f.calls.filter(c=>c.kind==='settled');
  expect(settled).toHaveLength(1);
  expect(settled[0]!.input.row.receipt.state).toBe('unknown');
  expect(settled[0]!.input.threadId).toBe(opsTaskThreadId(settled[0]!.input.row.id));
});

test('the thread is titled by the task, without the fan-out, CEO or 전체방 header',()=>{
  const question=opsTaskThreadView({text:OPS_FANOUT_HEADER+'전체방 정기 업무보고(6시) — 요약\n1. 상태',origin:{...origin},access:OPS_EXTERNAL_QUESTION_ACCESS});
  expect(question.title).toBe('OPS · 전체방 정기 업무보고(6시) — 요약');
  expect(question.notice).toContain('읽기 전용 질문');
  expect(question.notice).toContain('이 Mac 사용자의 지시로 실행됩니다');
  const own=opsTaskThreadView({text:seniorPostText('ask','\n\n오늘 할 일을 정리해 주세요.'),origin:{...origin,name:'전체방 · 이 Mac'}});
  expect(own.title).toBe('OPS · 오늘 할 일을 정리해 주세요.');
  expect(own.from).toBe('전체방 · 이 Mac');
});

function threadFixture(){
  const root=mkdtempSync(join(tmpdir(),'atz-ops-task-thread-store-'));chmodSync(root,0o700);roots.push(root);
  const store=new WorkroomThreadStore(root,{read:async()=>Buffer.alloc(32,7),create:async()=>Buffer.alloc(32,7)});
  const revisions=new Map<string,number>([['session_ops_1',1]]),writes:{sessionId:string;text:string}[]=[],states=new Map<string,string>();
  let service:WorkroomThreadService;
  const deps:WorkroomThreadDependencies={store,resolve:async()=>({fingerprint:'ops-folder',label:'AgentsToZ-OPS'}),
    inspect:id=>({state:states.get(id)??'running',inputRevision:revisions.get(id)??0}),
    start:async(_id,targetId,agent)=>{const id=crypto.randomUUID();revisions.set(id,0);return {written:true,session:{id,targetId,agent,state:'running',createdAt:new Date().toISOString(),exitCode:null,cols:100,rows:28}};},
    reply:async(_id,sessionId,text,revision)=>{writes.push({sessionId,text});revisions.set(sessionId,revision+1);await service.input(sessionId,text+'\r',revision+1);return {written:true};}};
  service=new WorkroomThreadService(deps);
  const adopt={id:opsTaskThreadId('row-1'),targetId:'registered_ops',agent:'codex' as const,sessionId:'session_ops_1',requestId:'req-1',from:'전체방 · 이 Mac',
    title:'OPS · 전체방 정기 업무보고(6시)',text:'전체방 정기 업무보고(6시) — 보고해 주세요.\r\n1. 업무 상태',notice:'「전체방 · 이 Mac」에서 이 Mac의 OPS에 맡긴 작업입니다.'};
  const local={owner:'local',active:()=>true,readAll:true};
  const read=async()=>(await service.perform('workroom.threads.read',{threadId:adopt.id},'registered_ops',crypto.randomUUID(),local));
  return {store,service,adopt,local,read,writes,revisions,states};
}

test('the running OPS Workroom becomes this Mac\'s own thread: listed under OPS here, invisible to another device',async()=>{
  const f=threadFixture();
  await f.service.adoptOpsTask(f.adopt);await f.service.adoptOpsTask(f.adopt);
  const list=await f.service.perform('workroom.threads.list',{},'registered_ops',crypto.randomUUID(),f.local);
  expect(list.threads?.map(t=>({id:t.id,title:t.title,state:t.state,sessionId:t.sessionId}))).toEqual([{id:f.adopt.id,title:'OPS · 전체방 정기 업무보고(6시)',state:'running',sessionId:'session_ops_1'}]);
  const page=await f.read();
  expect(page.messages?.map(m=>[m.role,m.kind,m.delivery])).toEqual([['user','request','written'],['system','notice','recorded']]);
  expect(page.messages?.[0]!.text).toBe('전체방 정기 업무보고(6시) — 보고해 주세요.\n1. 업무 상태');
  const peer=await f.service.perform('workroom.threads.list',{},'registered_ops',crypto.randomUUID(),{owner:'community:peer',active:()=>true,readAll:false});
  expect(peer.threads).toEqual([]);
  await expect(f.service.adoptOpsTask({...f.adopt,id:'ops-'+'a'.repeat(40)})).rejects.toThrow('OPS 업무 스레드');
});

test('the submitted result is the report: posted once, the closing reply does not repeat it, and a follow-up types into the same Workroom',async()=>{
  const f=threadFixture();await f.service.adoptOpsTask(f.adopt);
  const result={id:f.adopt.id,requestId:'req-1',state:'completed' as const,result:'1. 업무 상태: 정상\r\n2. 미완료: QR 실기',evidence:'read_project_git 8c366673'};
  await f.service.opsTaskResult('session_ops_1',result);await f.service.opsTaskResult('session_ops_1',result);
  await f.service.opsTaskResult('session_ops_1',{...result,requestId:'another-task'});
  await f.service.completed('session_ops_1',{key:'codex:turn-1',resultText:'보고를 제출했습니다. 1. 업무 상태: 정상'},1,()=>true);
  let page=await f.read();
  expect(page.thread?.state).toBe('completed');
  const results=page.messages!.filter(m=>m.kind==='result');
  expect(results.map(m=>m.text)).toEqual(['1. 업무 상태: 정상\n2. 미완료: QR 실기\n\n근거: read_project_git 8c366673']);
  const reply=await f.service.perform('workroom.threads.reply',{threadId:f.adopt.id,text:'QR 실기 확인을 12시 전에 끝내 주세요.',expectedRevision:page.thread!.revision},'registered_ops',crypto.randomUUID(),f.local);
  expect(reply.refusal).toBeUndefined();
  expect(f.writes).toEqual([{sessionId:'session_ops_1',text:'QR 실기 확인을 12시 전에 끝내 주세요.'}]);
  // A follow-up's own closing reply is the answer to it, so it is posted.
  await f.service.completed('session_ops_1',{key:'codex:turn-2',resultText:'12시 전에 QR 실기를 확인하겠습니다.'},2,()=>true);
  page=await f.read();
  expect(page.messages!.filter(m=>m.kind==='result').map(m=>m.text).at(-1)).toBe('12시 전에 QR 실기를 확인하겠습니다.');
});

test('a retired OPS Workroom leaves the thread ready to reopen it; the queue\'s give-up is noted once',async()=>{
  const f=threadFixture();await f.service.adoptOpsTask(f.adopt);
  await f.service.opsTaskSettled('session_ops_1',{id:f.adopt.id,requestId:'req-1',message:'앱이 재시작되어 실행 결과를 확인해야 합니다.'});
  await f.service.opsTaskSettled('session_ops_1',{id:f.adopt.id,requestId:'req-1',message:'앱이 재시작되어 실행 결과를 확인해야 합니다.'});
  let page=await f.read();
  expect(page.thread?.state).toBe('unknown');
  expect(page.messages!.filter(m=>m.text.startsWith('앱이 재시작'))).toHaveLength(1);
  const g=threadFixture();await g.service.adoptOpsTask(g.adopt);
  await g.service.opsTaskResult('session_ops_1',{id:g.adopt.id,requestId:'req-1',state:'completed',result:'끝',evidence:''});
  g.states.set('session_ops_1','exited');await g.service.ended('session_ops_1');
  page=await g.read();
  expect(page.thread?.state).toBe('completed');
  expect(page.messages!.at(-1)!.text).toContain('새 글을 보내면');
  expect((await g.store.get(g.adopt.id))?.continuation).toEqual({sessionId:'session_ops_1',mode:'resume'});
});

test('an unfinished OPS mirror never holds the project\'s one-task slot, and never counts as the person\'s team request',async()=>{
  const f=threadFixture();await f.service.adoptOpsTask(f.adopt);
  const created=await f.service.perform('workroom.threads.create',{agent:'codex',text:'OPS 메모를 정리해 주세요.'},'registered_ops',crypto.randomUUID(),f.local);
  expect(created.refusal).toBeUndefined();
  await f.service.idle();
  expect(await f.service.personTeamRequest('session_ops_1','registered_ops','x')).toBeUndefined();
});

test('this Mac\'s OPS project opens first in its own thread hub; other rows keep their order',()=>{
  const rows=[{targetId:'a'},{targetId:'b'},{targetId:'ops'},{targetId:'c'}];
  expect(opsProjectFirst(rows,'ops').map(r=>r.targetId)).toEqual(['ops','a','b','c']);
  expect(opsProjectFirst(rows).map(r=>r.targetId)).toEqual(['a','b','ops','c']);
  expect(opsProjectFirst(rows,'missing').map(r=>r.targetId)).toEqual(['a','b','ops','c']);
});
