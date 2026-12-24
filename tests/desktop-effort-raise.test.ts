import {appendFileSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {afterEach,expect,test} from 'bun:test';
import {ComputerUseEffort} from '../src/computerUseEffort';
import {computerUseEffortStopsMemory} from '../src/computerUseEffortSwitch';
import {DesktopEffortHostTrigger,codexDesktopTurnReader,hostRequestLevel,hostTurnRequestId,type DesktopHostEffortTarget} from '../src/computerUseEffortHostTrigger';
import {boundaryRequestId,computerUseEffortMcpRequest} from '../src/computerUseEffortMcp';
import {workroomEffortBoost} from '../src/workroomEffortPolicy';
import type {ComputerCallerHost} from '../src/computerUseCallerHost';

// 2026-12-16 real run (Codex Desktop, 「아젠투지라이브 스카이다이브 연구계획 수립」): desktop effort auto was on all day and the
// conversation never changed. Three causes, one test group each:
// 1. the AI's own boundaries were refused (no requestId) with a sentence that did not say what was missing;
// 2. one turn ran for two hours while the person sent six more messages into it, and only the first message sized the next
//    request;
// 3. the conversation sat at xhigh, which desktop auto never lowered, while 「더 올리기」 (on by default) lets it use the
//    whole range everywhere else.
const CODEX='com.openai.codex';
const T0=Date.parse('2026-12-16T10:00:00Z');
const HARD='레이스 컨디션과 데드락 원인을 깊이 분석하고 권한 격리 보안 검토와 아키텍처 설계까지 해줘';
const dirs:string[]=[];
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});

test('a boundary sent without requestId gets one derived from its content and minute; nothing else is filled',()=>{
  const body={operation:'boundary',phase:'implementation',context:'Jev 라우팅 구현',bundleId:CODEX};
  const request=computerUseEffortMcpRequest(body);
  expect(request).toMatchObject({operation:'effort-boundary',phase:'implementation',bundleId:CODEX});
  expect(String(request.requestId)).toMatch(/^auto_[a-f0-9]{32}$/);
  // The same boundary in the same minute is the same phase (a retry is not a second phase); another minute or phase is not.
  expect(boundaryRequestId(body,T0)).toBe(boundaryRequestId({...body},T0+59_000-(T0%60_000)));
  expect(boundaryRequestId(body,T0)).not.toBe(boundaryRequestId(body,T0+60_000));
  expect(boundaryRequestId(body,T0)).not.toBe(boundaryRequestId({...body,phase:'planning'},T0));
  // An explicit id is kept; other operations get none.
  expect(computerUseEffortMcpRequest({...body,requestId:'mine_12345'}).requestId).toBe('mine_12345');
  expect(computerUseEffortMcpRequest({operation:'status'})).toEqual({operation:'effort-status'});
});

test('a refused boundary names what is wrong',async()=>{
  const effort=new ComputerUseEffort(()=>T0,true,computerUseEffortStopsMemory());
  const call=async()=>({success:true});
  await expect(effort.agent('ai_1',{operation:'effort-boundary',phase:'planning',context:'계획',bundleId:CODEX},call as any,{state:'known',bundleIds:[CODEX]}))
    .rejects.toThrow('requestId');
  await expect(effort.agent('ai_1',{operation:'effort-boundary',requestId:'req_123456',phase:'later',context:'계획',bundleId:CODEX},call as any,{state:'known',bundleIds:[CODEX]}))
    .rejects.toThrow('phase');
});

function codexHome(){
  const home=mkdtempSync(join(tmpdir(),'desktop-effort-raise-'));dirs.push(home);
  mkdirSync(join(home,'sessions','2026','12','16'),{recursive:true});
  const id='01a27bbe-8b1f-4571-b6d9-c668f07392c6';
  const path=join(home,'sessions','2026','12','16',`rollout-2026-12-16T07-06-55-${id}.jsonl`);
  const line=(type:string,payload:Record<string,unknown>,at:number)=>JSON.stringify({timestamp:new Date(at).toISOString(),type,payload})+'\n';
  writeFileSync(path,line('session_meta',{id,originator:'Codex Desktop',model_provider:'openai',source:'vscode',thread_source:'user'},T0-3_600_000));
  writeFileSync(join(home,'session_index.jsonl'),JSON.stringify({id,thread_name:'라이브 연구',updated_at:'2026-12-16T00:00:00Z'})+'\n');
  const message=(turn:string,text:string,at:number)=>appendFileSync(path,line('event_msg',{type:'item_completed',turn_id:turn,item:{type:'UserMessage',content:[{type:'text',text}]}},at));
  const start=(turn:string,at:number)=>appendFileSync(path,line('event_msg',{type:'task_started',turn_id:turn,turn_attribution:{turn_id:turn,turn_trigger:'user',parent_turn_id:null,initiating_agent_path:null}},at));
  const end=(turn:string,at:number)=>appendFileSync(path,line('event_msg',{type:'task_complete',turn_id:turn},at));
  return {home,path,message,start,end};
}
function harness(c:ReturnType<typeof codexHome>){
  let now=T0;const queued:any[]=[];
  const target:DesktopHostEffortTarget={active:()=>true,queue:input=>{queued.push(input);return {state:'queued'};},note:()=>{}};
  const trigger=new DesktopEffortHostTrigger([codexDesktopTurnReader(c.home,async()=>[{full:c.path}])],target,()=>now);
  return {trigger,queued,advance:(ms:number)=>now+=ms,get now(){return now;}};
}
const turn=(n:number)=>`019b${String(n).padStart(4,'0')}-bbbb-7bbb-8bbb-bbbbbbbbbbbb`;

test('messages sent into a running Codex turn count: the latest one sizes the next request',async()=>{
  const c=codexHome(),h=harness(c);
  await h.trigger.scan();
  c.start(turn(1),h.now+1_000);c.message(turn(1),'README 오타 하나만 고쳐줘',h.now+1_000);
  // The person steers the same turn twice; the last message is the hard one.
  c.message(turn(1),'그리고 이 문장도 다듬어줘',h.now+30_000);
  c.message(turn(1),'데드락 원인을 찾아서 동시성 문제를 고쳐줘',h.now+60_000);
  c.end(turn(1),h.now+90_000);
  h.advance(100_000);await h.trigger.scan();
  expect(h.queued).toEqual([expect.objectContaining({requestId:hostTurnRequestId(CODEX,'라이브 연구',turn(1)),level:'high'})]);
  // The other way round: a hard start and an ordinary last message is an ordinary next request.
  c.start(turn(2),h.now+1_000);c.message(turn(2),'데드락 원인을 찾아서 동시성 문제를 고쳐줘',h.now+1_000);
  c.message(turn(2),'좋아, 이제 README 문단만 다듬어줘',h.now+20_000);c.end(turn(2),h.now+30_000);
  h.advance(40_000);await h.trigger.scan();
  expect(h.queued.at(-1)).toMatchObject({level:'medium'});
  expect(h.queued.at(-1)).not.toHaveProperty('boost');
});

test('a request that needs more than high carries its boost to the workflow',async()=>{
  const boost=workroomEffortBoost(HARD)?.level;
  expect(boost===('xhigh' as const)||boost===('max' as const)).toBe(true);
  expect(hostRequestLevel(HARD)).toEqual({tier:'high',boost:boost!});
  const c=codexHome(),h=harness(c);
  await h.trigger.scan();
  c.start(turn(3),h.now+1_000);c.message(turn(3),HARD,h.now+1_000);c.end(turn(3),h.now+5_000);
  h.advance(10_000);await h.trigger.scan();
  expect(h.queued).toEqual([expect.objectContaining({level:'high',boost})]);
});

const agentsToZ:ComputerCallerHost={state:'known',bundleIds:['com.intenet.agentstozbycs']};
function workflow(options:{raise?:boolean;screenEffort?:string}={}){
  let sequence=0;const dispatched:any[]=[];
  const effortHost=new ComputerUseEffort(()=>T0,true,computerUseEffortStopsMemory(),undefined,undefined,undefined,()=>false,undefined,
    options.raise===undefined?undefined:()=>options.raise!);
  effortHost.setHelper({dispatch:async job=>{dispatched.push(job);return 'sent';},unavailable:()=>null});
  const call=async(body:any):Promise<any>=>{
    if(body.operation==='scope-status')return {success:true,grants:[{grant:'a'.repeat(64),epoch:1,scope:{kind:'desktop'},owner:'agent'}]};
    if(body.operation==='scope-observe')return {success:true,epoch:1,observationId:'observation_'+(++sequence),observation:{foreground:{bundleId:CODEX},applications:[]},image:{data:'AAAA',mediaType:'image/jpeg',width:100,height:100}};
    return {success:true,receipt:{state:'confirmed',requestId:body.requestId}};
  };
  const help=(body:Record<string,unknown>)=>effortHost.agent('helper_1',body,call,agentsToZ);
  const queue=(level:'low'|'medium'|'high',n:number,boost?:'xhigh'|'max')=>effortHost.queueHostBoundary({requestId:hostTurnRequestId(CODEX,'라이브 연구',turn(n)),bundleId:CODEX,conversation:'라이브 연구',level,...(boost?{boost}:{})});
  const report=(taskId:string,seen:any)=>help({operation:'effort-report',taskId,observationId:seen.observationId,conversation:'라이브 연구',model:'GPT-6.3-Astra',effort:options.screenEffort??'medium',composerEmpty:true,pickerOpen:false,finish:false,running:false});
  return {effortHost,dispatched,help,queue,report};
}
const settle=()=>new Promise(resolve=>setTimeout(resolve,0));

test('「더 올리기」 on: a conversation at xhigh is brought down for an ordinary request instead of being kept',async()=>{
  const on=workflow({raise:true,screenEffort:'xhigh'});
  const {helperJob}=on.queue('medium',1);await settle();
  const seen=await on.help({operation:'effort-claim',jobId:helperJob.jobId});
  const next=await on.report(helperJob.jobId,seen);
  expect(next.task?.reason).not.toBe('preserved-current');
  expect(on.effortHost.helperJobs().at(-1)).toMatchObject({state:'claimed',requested:'medium'});
  // Off (or a host that does not wire the option): the old effort-only rule keeps the xhigh.
  for(const raise of [false,undefined]){
    const off=workflow({raise,screenEffort:'xhigh'});
    const job=off.queue('medium',1).helperJob;await settle();
    const kept=await off.report(job.jobId,await off.help({operation:'effort-claim',jobId:job.jobId}));
    expect(kept.task).toMatchObject({state:'held',reason:'preserved-current'});
  }
  // ultra is only ever a person's pin: kept even with the option on.
  const ultra=workflow({raise:true,screenEffort:'ultra'});
  const u=ultra.queue('medium',1).helperJob;await settle();
  expect((await ultra.report(u.jobId,await ultra.help({operation:'effort-claim',jobId:u.jobId}))).task).toMatchObject({reason:'preserved-current'});
});

test('「더 올리기」 on: a request that needs it asks for xhigh/max; off it stays at high; a boost is only for a high request',async()=>{
  expect(workflow({raise:true}).queue('high',1,'xhigh').helperJob).toMatchObject({requested:'xhigh'});
  expect(workflow({raise:true}).queue('high',1,'max').helperJob).toMatchObject({requested:'max'});
  expect(workflow({raise:false}).queue('high',1,'max').helperJob).toMatchObject({requested:'high'});
  expect(workflow({}).queue('high',1,'xhigh').helperJob).toMatchObject({requested:'high'});
  expect(()=>workflow({raise:true}).queue('medium',1,'xhigh')).toThrow();
  expect(()=>workflow({raise:true}).queue('high',1,'ultra' as any)).toThrow();
});
