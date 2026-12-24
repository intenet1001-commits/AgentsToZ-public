import {expect,test} from 'bun:test';
import {ComputerUseEffort} from '../src/computerUseEffort';
import {COMPUTER_USE_EFFORT_MCP_TOOL,computerUseEffortMcpRequest} from '../src/computerUseEffortMcp';
import {EFFORT_HELPER_FOR,EFFORT_HELPER_TOOLS,effortHelperApprovalArgs,effortHelperJobInstruction,type EffortHelperJobView} from '../src/computerUseEffortHelper';
import {EFFORT_HELPER_BOOT_MS,EffortHelperPool,type EffortHelperPoolDeps} from '../src/computerUseEffortHelperPool';
import {OPS_WORKER_PREAPPROVED_TOOLS} from '../src/opsWorkerToolApproval';
import {aiTerminalLaunchArgs} from '../src/aiTerminalLaunchArgs';
import {computerUseEffortStopsMemory} from '../src/computerUseEffortSwitch';
import {MODEL_EFFORT_ADVICE_POLICY,MODEL_EFFORT_CONTROL_PROCEDURE} from '../src/modelEffortAdvicePolicy';
import type {ComputerCallerHost} from '../src/computerUseCallerHost';
import {computerUseMcpRequest,computerUseMcpResult} from '../src/computerUseMcp';

// 에포트 도우미 (2026-11-16): the AI inside the Claude app asks; the Codex CLI helper in OPS changes it.
const claudeApp='com.anthropic.claudefordesktop',grant='a'.repeat(64);
const insideClaude:ComputerCallerHost={state:'known',bundleIds:['com.anthropic.claudefordesktop']};
const agentsToZ:ComputerCallerHost={state:'known',bundleIds:['com.intenet.agentstozbycs']};
function fixture(options:{granted?:boolean;front?:string;helper?:boolean;delivery?:()=>Promise<any>;liveSessionId?:string;applicationGrant?:boolean}={}){
 let now=1_000_000,selection='medium',picker=false,sequence=0,granted=options.granted??true,front=options.front??claudeApp;
 const stops=computerUseEffortStopsMemory();
 const host=new ComputerUseEffort(()=>now,true,stops,options.liveSessionId?async()=>({sessionId:options.liveSessionId,
   starting:{turnId:'fixture-turn',model:'same-model',effort:'medium',observedAt:now},mark:()=>()=>({state:'awaiting-next-request'})}):undefined),calls:any[]=[],jobs:EffortHelperJobView[]=[];
 if(options.helper!==false)host.setHelper({dispatch:async job=>{jobs.push(job);return options.delivery?options.delivery():'sent';},unavailable:()=>null});
 const call=async(body:any):Promise<any>=>{calls.push(body);
  if(body.operation==='scope-status')return {success:true,grants:granted?[{grant,epoch:1,scope:options.applicationGrant?{kind:'application',application:{bundleId:front}}:{kind:'desktop'},owner:'agent'}]:[]};
  if(body.operation==='scope-observe')return {success:true,epoch:1,observationId:'observation_'+(++sequence),observation:{foreground:{bundleId:front},applications:[{id:'target_app',bundleId:claudeApp}]},image:{data:'AAAA',mediaType:'image/jpeg',width:100,height:100}};
  if(body.operation==='scope-click'){if(body.x===10)picker=true;else{selection=body.x===30?'low':'high';picker=false;}return {success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}};}
  return {success:true,receipt:{state:'confirmed',requestId:body.requestId}};
 };
 const ask=(body:Record<string,unknown>,caller:ComputerCallerHost|undefined=insideClaude)=>host.agent('asker_1',body,call,caller);
 const help=(body:Record<string,unknown>,caller:ComputerCallerHost|undefined=agentsToZ,connection='helper_1')=>host.agent(connection,body,call,caller);
 const boundary=(requestId='phase_0001',phase='planning',context='설계',extra:Record<string,unknown>={bundleId:claudeApp})=>ask({operation:'effort-boundary',requestId,phase,context,...extra});
 const report=(taskId:string,seen:any,finish=false,extra:Record<string,unknown>={})=>help({operation:'effort-report',taskId,observationId:seen.observationId,conversation:'에포트 대화',model:'same-model',effort:selection,composerEmpty:true,pickerOpen:picker,finish,...extra});
 const click=(taskId:string,seen:any,x:number)=>help({operation:'effort-action',taskId,action:{operation:'click',requestId:'action_'+sequence+'_'+x,observationId:seen.observationId,displayId:'display_fixture',x,y:10,button:'left',clickCount:1,axOnly:true}});
 return {host,call,calls,jobs,stops,ask,help,boundary,report,click,advance:(ms:number)=>now+=ms,grant:()=>granted=true,front:(id:string)=>front=id,get selection(){return selection;}};
}
const settle=()=>new Promise(resolve=>setTimeout(resolve,0));

test('Live Codex effort uses the original app grant and receipt, and revocation stops the next action',async()=>{
 const f=fixture({front:'com.openai.codex',applicationGrant:true,liveSessionId:'session-fixture'});
 let active=true;
 await expect(f.host.liveCodexEffortStatus('에포트 대화','another-session')).rejects.toThrow('원래 실행 기록');
 const read=f.host.queueLiveCodexEffort('confirmed-live','live-choice-0001','에포트 대화','session-fixture','high',()=>active);
 const {jobId}=f.jobs[0]!;
 const seen=await f.help({operation:'effort-claim',jobId});
 expect(seen.task.requested).toBe('high');
 expect(read()).toMatchObject({state:'claimed'});
 await f.report(jobId,seen);
 active=false;
 await expect(f.click(jobId,seen,10)).rejects.toThrow('허용이 끝났습니다');
 expect(f.calls.filter(row=>row.operation==='scope-click')).toEqual([]);
});

test('Live Codex effort separates acceptance from the observed result and keeps the original job',async()=>{
 const f=fixture({front:'com.openai.codex',applicationGrant:true,liveSessionId:'session-fixture'});
 const queue=()=>f.host.queueLiveCodexEffort('confirmed-live','live-choice-0002','에포트 대화','session-fixture','high',()=>true);
 const read=queue();const retry=queue();
 expect(f.jobs).toHaveLength(1);expect(read().state).not.toBe('done');
 const {jobId}=f.jobs[0]!;
 let seen=await f.help({operation:'effort-claim',jobId});
 await f.report(jobId,seen);
 await f.click(jobId,seen,10);seen=await f.help({operation:'effort-observe',taskId:jobId});await f.report(jobId,seen);
 await f.click(jobId,seen,20);seen=await f.help({operation:'effort-observe',taskId:jobId});
 expect(retry().state).toBe('claimed');
 await f.report(jobId,seen,true);
 expect(read()).toMatchObject({state:'done',previous:'medium',current:'high',appliesFrom:'next-request'});
 expect(retry()).toEqual(read());
});

test('an app grant owned by Live changes effort without giving the helper general Control access',async()=>{
 const f=fixture({front:'com.openai.codex',applicationGrant:true,liveSessionId:'session-fixture'});
 let leases=0,released=0,helperScopeCalls=0;
 const read=f.host.queueLiveCodexEffort('phone-live','live-choice-private','에포트 대화','session-fixture','high',()=>true,async()=>{
  leases++;
  return {request:f.call,release:()=>{released++;}};
 });
 const {jobId}=f.jobs[0]!;
 const help=(body:Record<string,unknown>)=>f.host.agent('helper_1',body,async()=>{helperScopeCalls++;throw Error('generic Control scope used');},agentsToZ);
 let seen=await help({operation:'effort-claim',jobId});
 expect([leases,released,helperScopeCalls]).toEqual([1,0,0]);
 expect(seen.grants).toBeUndefined();
 expect(JSON.stringify(seen)).not.toContain(grant);
 const report=(pickerOpen:boolean,finish=false)=>help({operation:'effort-report',taskId:jobId,
  observationId:seen.observationId,conversation:'에포트 대화',model:'same-model',effort:f.selection,composerEmpty:true,pickerOpen,finish});
 const click=(x:number)=>help({operation:'effort-action',taskId:jobId,action:{operation:'click',requestId:`scope-choice-${x}`,
  observationId:seen.observationId,displayId:'display_fixture',x,y:10,button:'left',clickCount:1,axOnly:true}});
 await report(false);
 await click(10);
 seen=await help({operation:'effort-observe',taskId:jobId});await report(true);
 await click(20);seen=await help({operation:'effort-observe',taskId:jobId});
 await report(false,true);
 expect(read()).toMatchObject({state:'done',previous:'medium',current:'high',appliesFrom:'next-request'});
 expect([leases,released,helperScopeCalls]).toEqual([1,1,0]);
 await help({operation:'effort-claim',jobId});
 expect([leases,released,helperScopeCalls]).toEqual([1,1,0]);
});

test.each(['phone','helper'] as const)('a Live app grant acquired after the %s disconnects is returned without an observation',async who=>{
 const f=fixture({front:'com.openai.codex',applicationGrant:true,liveSessionId:'session-fixture'});
 let active=true,released=0;
 let resolveGrant!:(control:{request:typeof f.call;release:()=>void})=>void;
 const pendingControl=new Promise<{request:typeof f.call;release:()=>void}>(resolve=>{resolveGrant=resolve;});
 const read=f.host.queueLiveCodexEffort('phone-live','live-choice-revoked','에포트 대화','session-fixture','high',()=>active,()=>pendingControl);
 const {jobId}=f.jobs[0]!;
 const pending=f.help({operation:'effort-claim',jobId});
 if(who==='phone')active=false;
 else f.host.end('helper_1');
 resolveGrant({request:f.call,release:()=>{released++;}});
 await pending;
 expect(read()).toMatchObject(who==='phone'?{state:'cancelled',reason:'live-ended'}:{state:'expired',reason:'helper-ended'});
 expect(released).toBe(1);
 expect(f.calls).toEqual([]);
});

test('a Live private scope refused by Control is held without falling back to a helper grant',async()=>{
 const f=fixture({front:'com.openai.codex',applicationGrant:true,liveSessionId:'session-fixture'});
 const read=f.host.queueLiveCodexEffort('phone-live','live-choice-unavailable','에포트 대화','session-fixture','high',()=>true,
  async()=>{throw Error('target unavailable');});
 const {jobId}=f.jobs[0]!;
 expect((await f.help({operation:'effort-claim',jobId})).helperJob.state).toBe('held');
 expect(read()).toMatchObject({state:'held',reason:'application-control-unavailable',actions:0});
 expect(f.calls).toEqual([]);
});

test('the AI inside the Claude app hands its boundary to the Codex helper; it neither observes nor waits',async()=>{
 const f=fixture();
 const asked=await f.boundary();
 expect(asked.helperJob).toMatchObject({helper:'codex',bundleId:claudeApp,requested:'high',phase:'planning'});
 expect(asked.helperJob.conversation).toBeUndefined();expect(asked.guidance).toContain('기다리지 말고');
 // Nothing on the asking connection reached Computer Use, and its app's policy was never made.
 expect(f.calls).toHaveLength(0);expect(f.host.list()).toEqual([]);
 await settle();expect(f.jobs.map(j=>j.jobId)).toEqual([asked.helperJob.jobId]);
 // The same boundary again is the same job; changed content under that ID is refused.
 expect((await f.boundary()).helperJob.jobId).toBe(asked.helperJob.jobId);
 await expect(f.boundary('phase_0001','planning','다른 문맥')).rejects.toThrow('같은 요청 ID');
 await settle();expect(f.jobs).toHaveLength(1);
 // An unreadable host is refused by Computer Use anyway, so it is handed over too.
 expect((await f.ask({operation:'effort-boundary',requestId:'phase_unknown',phase:'implementation',context:'구현',bundleId:'com.openai.codex'},{state:'unknown',reason:'lsof'})).helperJob.helper).toBe('claude');
});

test('the own app is set for its next request: no flipping within a turn, no repeat of the same level',async()=>{
 const f=fixture();
 const plan=(await f.boundary('phase_0001','planning','설계')).helperJob;expect(plan.requested).toBe('high');
 // The same level again (a new phase ID) is not handed over again: it would only move the person's screen.
 const again=await f.boundary('phase_0002','planning','설계 다시');expect(again.skipped).toBe('same-level');expect(again.helperJob.jobId).toBe(plan.jobId);
 // Verification and handoff do not know the next request: nothing changes, so a follow-up never drops to low.
 for(const [id,phase] of [['phase_0003','verification'],['phase_0004','handoff']] as const){
  const r=await f.boundary(id,phase,'확인');expect(r.helperJob).toBeNull();expect(r.skipped).toBe('next-request-unknown');
 }
 const impl=await f.boundary('phase_0005','implementation','구현');
 expect(impl.skipped).toBe('keeping-high');
 expect(impl.helperJob.jobId).toBe(plan.jobId);
 const routine=await f.boundary('phase_0006','implementation','오타 수정');
 expect(routine.helperJob).toMatchObject({requested:'low',state:'queued'});
 await settle();expect(f.jobs).toHaveLength(1);expect(f.host.helperJobs().map(j=>j.requested)).toEqual(['high','low']);
});

test('an AI driving another app keeps the old path; the app alone without a conversation is refused there',async()=>{
 const f=fixture();
 await expect(f.ask({operation:'effort-boundary',requestId:'phase_0001',phase:'planning',context:'설계',bundleId:claudeApp},agentsToZ)).rejects.toThrow('대화 이름');
 const seen=await f.ask({operation:'effort-boundary',requestId:'phase_0002',phase:'planning',context:'설계',bundleId:claudeApp,conversation:'에포트 대화'},agentsToZ);
 expect(seen.task.state).toBe('observing');expect(seen.helperJob).toBeUndefined();
 // Without a helper pool (tests; the app always attaches one) the old path stands: Computer Use refuses its input.
 const none=fixture({helper:false});
 await expect(none.boundary()).rejects.toThrow('대화 이름');
 expect((await none.boundary('phase_0003','planning','설계',{bundleId:claudeApp,conversation:'에포트 대화'})).helperJob).toBeUndefined();
});

// 3호 2026-11-23: the MCP mapper's hand list of effort operations lacked effort-claim, so a helper's claim never reached the
// runtime (「컴퓨터 제어 요청이 올바르지 않습니다」 for every job since 11-16). The fixture below calls the runtime directly; this
// checks the path the helper's MCP call really takes: the tool's request, then the connection's request mapper.
test('every desktop effort operation, claim included, reaches the runtime unchanged through the MCP request path',()=>{
  const sample:Record<string,Record<string,unknown>>={claim:{jobId:'ej_'+'0'.repeat(32)},boundary:{requestId:'request_01',phase:'planning',bundleId:'com.anthropic.claudefordesktop'}};
  for(const operation of COMPUTER_USE_EFFORT_MCP_TOOL.inputSchema.properties.operation.enum){
    const body=computerUseEffortMcpRequest({operation,...(sample[operation]??{})});
    expect(computerUseMcpRequest(body)).toEqual(body);
  }
  expect(computerUseMcpRequest(computerUseEffortMcpRequest({operation:'claim',jobId:'ej_'+'a'.repeat(32)}))).toEqual({operation:'effort-claim',jobId:'ej_'+'a'.repeat(32)});
  expect(()=>computerUseMcpRequest({operation:'effort-unknown'})).toThrow();
});
test('the helper claims, names the running conversation, changes the picker and the job is done',async()=>{
 const f=fixture();const {jobId}=(await f.boundary()).helperJob;
 // Neither the asking AI nor an AI inside the same app may take the job.
 await expect(f.ask({operation:'effort-claim',jobId})).rejects.toThrow('자기가 맡긴');
 await expect(f.help({operation:'effort-claim',jobId},insideClaude,'helper_2')).rejects.toThrow('도우미가 될 수 없습니다');
 let seen=await f.help({operation:'effort-claim',jobId});
 expect(seen.task).toMatchObject({requestId:jobId,requested:'high',state:'observing'});expect(seen.target.conversation).toBeNull();
 expect(seen.guidance).toContain('Never focus-app');
 expect(f.host.idleHelpers()).toEqual([]);
 await expect(f.help({operation:'effort-claim',jobId},agentsToZ,'helper_2')).rejects.toThrow('다른 도우미');
 await f.report(jobId,seen,false,{running:true});
 expect((await f.ask({operation:'effort-status'})).conversationContext).toBeUndefined();
 await f.click(jobId,seen,10);seen=await f.help({operation:'effort-observe',taskId:jobId});await f.report(jobId,seen);
 await f.click(jobId,seen,20);seen=await f.help({operation:'effort-observe',taskId:jobId});expect(f.selection).toBe('high');
 expect((await f.ask({operation:'effort-status'})).conversationContext).toBeUndefined();
 expect((await f.report(jobId,seen,true)).task.state).toBe('screen-observed');
 const view=f.host.helperJobs().at(-1)!;
 expect(view).toMatchObject({state:'done',conversation:'에포트 대화',report:{effort:'high'}});
 expect(f.host.idleHelpers()).toEqual(['helper_1']);
 const context={id:jobId,bundleId:claudeApp,model:'same-model',previousEffort:'medium',effort:'high',
   observedAt:1_000_000,verification:'agent-screen-observation',appliesFrom:'next-request',
   runtime:{state:'unavailable',reason:'runtime-adapter-unavailable'}};
 const callCount=f.calls.length;
 const status=await f.ask(computerUseMcpRequest(computerUseEffortMcpRequest({operation:'status'})));
 const mcp=computerUseMcpResult(status);
 expect(mcp.structuredContent).toMatchObject({conversationContext:context});
 expect(JSON.parse(mcp.content[0]!.text!).conversationContext).toEqual(context);
 expect((await f.help({operation:'effort-status'},agentsToZ,'another_1')).conversationContext).toBeUndefined();
 const skipped=await f.boundary('phase_verify','verification','확인');
 expect(skipped).toMatchObject({skipped:'next-request-unknown',conversationContext:context});
 expect((await f.boundary('phase_same','planning','설계')).conversationContext).toEqual(context);
 // The next phase of the same asking AI already knows its conversation's name.
 expect(await f.boundary('phase_0002','implementation','구현')).toMatchObject({
   skipped:'keeping-high',helperJob:{conversation:'에포트 대화',requested:'high'},conversationContext:context,
 });
 const other=await f.boundary('phase_other','planning','설계',{bundleId:claudeApp,conversation:'다른 대화'});
 expect(other.helperJob).toMatchObject({conversation:'다른 대화',requested:'high'});
 expect(other.helperJob.jobId).not.toBe(jobId);
 expect(f.host.idleHelpers()).toEqual([]);
 expect(other.conversationContext).toBeUndefined();
 expect((await f.ask({operation:'effort-status'})).conversationContext).toBeUndefined();
 expect(f.calls).toHaveLength(callCount);
 // The helper never typed, asked for access or brought the app forward.
 expect(f.calls.some(c=>/type-text|request-access|focus-app/.test(c.operation))).toBe(false);
});

test('a late unnamed helper cannot replace a newer explicit conversation on the asking connection',async()=>{
 const f=fixture();
 const {jobId}=(await f.boundary()).helperJob;
 let seen=await f.help({operation:'effort-claim',jobId});
 await f.boundary('phase_explicit','verification','검사',{bundleId:claudeApp,conversation:'새 대화'});
 await f.report(jobId,seen,false,{running:true});
 await f.click(jobId,seen,20);
 seen=await f.help({operation:'effort-observe',taskId:jobId});
 await f.report(jobId,seen,true);
 const status=await f.ask({operation:'effort-status'});
 expect(status.helperJob).toBeNull();
 expect(status.conversationContext).toBeUndefined();
 expect((await f.boundary('phase_new','implementation','구현',{})).helperJob.conversation).toBe('새 대화');
});

// 3호 2026-11-23, the first live helper job: the AI put the read values in `screen` (the tool lists it, for action) and left
// out finish (the guidance says finish=true at the end). Every report was refused with one generic sentence, so it held the
// job as unsupported-picker. Both shapes are the same report now, and a refusal names what is wrong.
test('a report may carry the screen values in screen and leave out finish; a refusal names the problem',async()=>{
 const f=fixture();const {jobId}=(await f.boundary()).helperJob;
 let seen=await f.help({operation:'effort-claim',jobId});
 const screen={conversation:'에포트 대화',model:'same-model',effort:f.selection,composerEmpty:true,pickerOpen:false,running:true};
 await expect(f.help({operation:'effort-report',taskId:jobId,observationId:'other_observation',screen})).rejects.toThrow('observationId는 마지막 관찰');
 await expect(f.help({operation:'effort-report',taskId:jobId,observationId:seen.observationId,screen,conversation:'에포트 대화'})).rejects.toThrow('넣지 않는 항목 screen');
 await expect(f.help({operation:'effort-report',taskId:jobId,observationId:seen.observationId,conversation:'에포트 대화'})).rejects.toThrow('빠진 항목 model, effort, composerEmpty, pickerOpen');
 const first=await f.help({operation:'effort-report',taskId:jobId,observationId:seen.observationId,screen});
 expect(first.task.state).toBe('observing');
 await f.click(jobId,seen,10);seen=await f.help({operation:'effort-observe',taskId:jobId});
 const {running:_,...again}=screen;await f.help({operation:'effort-report',taskId:jobId,observationId:seen.observationId,...again,effort:f.selection,pickerOpen:true});
 await f.click(jobId,seen,20);seen=await f.help({operation:'effort-observe',taskId:jobId});expect(f.selection).toBe('high');
 const done=await f.help({operation:'effort-report',taskId:jobId,observationId:seen.observationId,screen:{...again,effort:'high'},finish:true});
 expect(done.task.state).toBe('screen-observed');
 expect(f.host.helperJobs().at(-1)).toMatchObject({state:'done',conversation:'에포트 대화'});
});
test('a key without modifiers means none, and the helper is told how to close the picker',async()=>{
 const f=fixture();const {jobId}=(await f.boundary()).helperJob;
 let seen=await f.help({operation:'effort-claim',jobId});
 expect(seen.guidance).toContain('close the picker with Escape');
 await f.report(jobId,seen,false,{running:true});
 await f.click(jobId,seen,10);seen=await f.help({operation:'effort-observe',taskId:jobId});await f.report(jobId,seen);
 const key=(extra:Record<string,unknown>)=>f.help({operation:'effort-action',taskId:jobId,action:{operation:'key',requestId:'keyaction_'+Object.keys(extra).length,observationId:seen.observationId,key:'ArrowLeft',...extra}});
 // 2026-12-13 v4347 real run: the refusal made the helper observe again and its job held; no modifiers now means none.
 expect((await key({})).receipt).toMatchObject({requestId:'keyaction_0'});
 seen=await f.help({operation:'effort-observe',taskId:jobId});await f.report(jobId,seen);
 await expect(key({modifiers:['command']})).rejects.toThrow('메시지 전송 키와 단축키');
});
test('the Codex app picker labels Light and Extra High read as low and xhigh',async()=>{
 const f=fixture();const {jobId}=(await f.boundary()).helperJob;
 const seen=await f.help({operation:'effort-claim',jobId});
 // Extra High is the person's higher level: kept, not unsupported.
 const kept=await f.help({operation:'effort-report',taskId:jobId,observationId:seen.observationId,conversation:'에포트 대화',model:'GPT-6.2 Astra',effort:'Extra High',composerEmpty:true,pickerOpen:false,running:true});
 expect(kept.task).toMatchObject({state:'held',reason:'preserved-current'});
 // The helper is told why, so its one-line report names the kept level instead of guessing (it once said "still replying").
 expect(kept.guidance).toContain('더 높은 값 유지 — xhigh 그대로');
 expect(kept.guidance).toContain('선택창을 열지 말고');
 const g=fixture();const job=(await g.boundary()).helperJob.jobId,front=await g.help({operation:'effort-claim',jobId:job});
 const light=await g.help({operation:'effort-report',taskId:job,observationId:front.observationId,conversation:'에포트 대화',model:'GPT-6.2 Sol',effort:'Light',composerEmpty:true,pickerOpen:false,running:true});
 expect(light.task.state).toBe('observing');
});
test('an unnamed conversation that is not visibly running is not changed',async()=>{
 const f=fixture();const {jobId}=(await f.boundary()).helperJob;
 const seen=await f.help({operation:'effort-claim',jobId});
 expect((await f.report(jobId,seen,false,{running:false})).task).toMatchObject({state:'held',reason:'target-unconfirmed'});
 expect(f.host.helperJobs().at(-1)).toMatchObject({state:'held',reason:'target-unconfirmed'});
 expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(0);
});

test('the helper never brings the app forward, and does not see another app the person is using',async()=>{
 const f=fixture({front:'com.apple.TextEdit'});const {jobId}=(await f.boundary()).helperJob;
 const seen=await f.help({operation:'effort-claim',jobId});
 expect(seen.task).toMatchObject({state:'held',reason:'target-not-front'});expect(seen.image).toBeUndefined();expect(seen.observationId).toBeUndefined();
 expect(f.host.helperJobs().at(-1)!.state).toBe('held');
 // Even with the app in front, focus-app is refused for a helper task.
 const g=fixture();const job=(await g.boundary()).helperJob.jobId,front=await g.help({operation:'effort-claim',jobId:job});
 await g.report(job,front,false,{running:true});
 await expect(g.help({operation:'effort-action',taskId:job,action:{operation:'focus-app',requestId:'focus_0001',observationId:front.observationId,applicationId:'target_app'}})).rejects.toThrow('앞으로 가져오지');
});

test('without its own grant the helper is told to ask the person once, and the job waits for it',async()=>{
 const f=fixture({granted:false});const {jobId}=(await f.boundary()).helperJob;
 const first=await f.help({operation:'effort-claim',jobId});
 expect(first.needsAccess).toBe(true);expect(first.guidance).toContain('스스로 승인하지 않습니다');expect(first.guidance).toContain('턴을 끝내지 마세요');expect(first.guidance).toContain('15초 뒤 한 번');
 expect(f.host.helperJobs().at(-1)).toMatchObject({state:'claimed',reason:'awaiting-access'});
 // The runtime lets this helper take its asker's idle grant sooner (computer-use-standing-allowance); nobody else's.
 expect(f.host.delegatorAwaitingAccess('helper_1')).toBe('asker_1');expect(f.host.delegatorAwaitingAccess('helper_2')).toBeUndefined();expect(f.host.delegatorAwaitingAccess('asker_1')).toBeUndefined();
 f.grant();expect((await f.help({operation:'effort-claim',jobId})).task.state).toBe('observing');
 expect(f.host.delegatorAwaitingAccess('helper_1')).toBeUndefined();
});

test('one job in hand per helper: the next is sent when it ends, an unknown delivery is never resent',async()=>{
 const f=fixture();const one=(await f.boundary()).helperJob.jobId;
 // A second asker for another app goes to the other helper at once; for this helper it waits.
 await f.host.agent('asker_2',{operation:'effort-boundary',requestId:'phase_0101',phase:'planning',context:'설계',bundleId:'com.openai.codex'},async()=>({}),{state:'known',bundleIds:['com.openai.codex']});
 await f.host.agent('asker_3',{operation:'effort-boundary',requestId:'phase_0201',phase:'implementation',context:'구현',bundleId:claudeApp},async()=>({}),{state:'known',bundleIds:[claudeApp]});
 await settle();expect(f.jobs.map(j=>j.helper)).toEqual(['codex','claude']);
 const seen=await f.help({operation:'effort-claim',jobId:one});
 await f.help({operation:'effort-hold',taskId:one,reason:'unsupported-picker'});await settle();
 expect(f.jobs.map(j=>j.helper)).toEqual(['codex','claude','codex']);expect(seen.task.state).toBe('observing');
 // A delivery that may have reached the helper counts as sent: nothing is typed again, it expires instead.
 const unknown=fixture({delivery:async()=>{throw Error('socket closed');}});
 await unknown.boundary();await settle();
 await unknown.host.agent('asker_9',{operation:'effort-boundary',requestId:'phase_0901',phase:'planning',context:'설계',bundleId:claudeApp},async()=>({}),insideClaude);
 await settle();expect(unknown.jobs).toHaveLength(1);
 unknown.advance(181_000);
 await unknown.host.agent('asker_10',{operation:'effort-boundary',requestId:'phase_1001',phase:'planning',context:'설계',bundleId:claudeApp},async()=>({}),insideClaude);
 await settle();expect(unknown.jobs).toHaveLength(2);
 expect(unknown.host.helperJobs()[0]).toMatchObject({state:'expired',reason:'not-claimed'});
});

test('an unclaimed delivery expires on status and cannot block a fresh boundary at the same effort',async()=>{
 const f=fixture();const first=(await f.boundary()).helperJob.jobId;await settle();
 f.advance(181_000);
 expect((await f.ask({operation:'effort-status'})).helperJob).toMatchObject({jobId:first,state:'expired',reason:'not-claimed'});
 expect((await f.boundary()).helperJob).toMatchObject({jobId:first,state:'expired'});
 expect((await f.help({operation:'effort-claim',jobId:first})).helperJob).toMatchObject({state:'expired'});
 expect(f.calls).toEqual([]);
 expect(f.jobs).toHaveLength(1);
 const fresh=await f.boundary('phase_0002');
 expect(fresh.skipped).toBeUndefined();
 expect(fresh.helperJob.jobId).not.toBe(first);
 await settle();expect(f.jobs.map(job=>job.jobId)).toEqual([first,fresh.helperJob.jobId]);
});

test('a conversation the person changed by hand, the switch and ended connections all stop helper jobs',async()=>{
 const f=fixture();
 f.stops.write([{bundleId:claudeApp,conversation:'에포트 대화',at:1}]);
 const fresh=new ComputerUseEffort(()=>1_000_000,true,f.stops);fresh.setHelper({dispatch:async()=>'sent',unavailable:()=>null});
 await expect(fresh.agent('asker_1',{operation:'effort-boundary',requestId:'phase_0001',phase:'planning',context:'설계',bundleId:claudeApp,conversation:'에포트 대화'},async()=>({}),insideClaude)).rejects.toThrow('직접 바꾼');
 // The pool says why it cannot take a job: no job is made.
 const offline=new ComputerUseEffort(()=>1_000_000,true);offline.setHelper({dispatch:async()=>'sent',unavailable:()=>'OPS 운영 폴더가 없어'});
 await expect(offline.agent('asker_1',{operation:'effort-boundary',requestId:'phase_0001',phase:'planning',context:'설계',bundleId:claudeApp},async()=>({}),insideClaude)).rejects.toThrow('OPS');
 expect(offline.helperJobs()).toEqual([]);
 const {jobId}=(await f.boundary()).helperJob;await f.help({operation:'effort-claim',jobId});
 f.host.end('helper_1');expect(f.host.helperJobs().at(-1)).toMatchObject({state:'expired',reason:'helper-ended'});
 await f.boundary('phase_0002','implementation','구현');f.host.setAutomatic(false);
 expect(f.host.helperJobs().at(-1)).toMatchObject({state:'cancelled',reason:'switch-off'});
});

test('the MCP tool carries claim, jobId and running, and its description sends the own app to a helper',()=>{
 expect(computerUseEffortMcpRequest({operation:'claim',jobId:'ej_'+'0'.repeat(32)})).toEqual({operation:'effort-claim',jobId:'ej_'+'0'.repeat(32)});
 expect(COMPUTER_USE_EFFORT_MCP_TOOL.inputSchema.properties.running.type).toBe('boolean');
 expect(COMPUTER_USE_EFFORT_MCP_TOOL.description).toContain('helper Workroom');
 expect(COMPUTER_USE_EFFORT_MCP_TOOL.description).not.toContain('so use another AI for it');
 // Orca 「변형 A」 (2026-12-05): reports carry the chat kind and any scope notice; the AI repeats the launch-default line once.
 // Claude Code keeps about 2,000 characters of a tool description.
 expect(COMPUTER_USE_EFFORT_MCP_TOOL.inputSchema.properties.chatKind.enum).toEqual(['structured','terminal']);
 expect(COMPUTER_USE_EFFORT_MCP_TOOL.inputSchema.properties.screen.properties.notice.maxLength).toBe(200);
 expect(COMPUTER_USE_EFFORT_MCP_TOOL.description).toContain('conversationContext.launchDefault.line');
 expect(COMPUTER_USE_EFFORT_MCP_TOOL.description.length).toBeLessThanOrEqual(2_000);
 expect(()=>effortHelperJobInstruction('ej_nothex')).toThrow();
 expect(effortHelperJobInstruction('ej_'+'a'.repeat(32))).toContain('operation=claim, jobId=ej_'+'a'.repeat(32));
});

test('helpers are the other vendor and pre-approve only the effort and Computer Use tools',()=>{
 expect(EFFORT_HELPER_FOR).toEqual({'com.anthropic.claudefordesktop':'codex','com.openai.codex':'claude','com.nousresearch.hermes':'claude','com.google.antigravity':'claude','com.stablyai.orca':'claude','sh.paseo.desktop':'claude'});
 expect([...EFFORT_HELPER_TOOLS]).toEqual(['agentstoz_use_desktop_effort','agentstoz_use_computer_session']);
 // An OPS worker still never gets Computer Use.
 expect(OPS_WORKER_PREAPPROVED_TOOLS.some(t=>/computer|desktop_effort/.test(t))).toBe(false);
 expect(effortHelperApprovalArgs('claude')).toEqual(['--allowedTools','mcp__agentstoz_use__agentstoz_use_desktop_effort,mcp__agentstoz_use__agentstoz_use_computer_session']);
 const codex=aiTerminalLaunchArgs('codex','session_1',undefined,false,null,null,false,'low',null,'effort-helper');
 expect(codex.join(' ')).toContain('mcp_servers.agentstoz_use.tools.agentstoz_use_computer_session.approval_mode="approve"');
 expect(codex.join(' ')).not.toContain('agentstoz_use_send_workroom_instruction');
 // Nobody answers a helper's screen: Codex's startup update menu is turned off for the helper. Since 2026-12-11 every OPS
 // worker is unattended in the same way and turns it off too (tests/ops-worker-tool-approval.test.ts); a person's launch keeps it.
 expect(codex.join(' ')).toContain('-c check_for_update_on_startup=false');
 expect(aiTerminalLaunchArgs('codex','session_1',undefined,false,null,null,false,'low',null,false).join(' ')).not.toContain('check_for_update_on_startup');
 expect(aiTerminalLaunchArgs('codex','session_1',undefined,false,null,null,false,'low',null,true).join(' ')).toContain('-c check_for_update_on_startup=false');
 // A bypass launch never takes the pre-approval.
 expect(aiTerminalLaunchArgs('claude','session_1',undefined,true,null,null,false,null,null,'effort-helper').join(' ')).not.toContain('allowedTools');
});

function pool(over:Partial<EffortHelperPoolDeps>={}){
 const log:string[]=[];let n=0,now=1_000_000;const live=new Set<string>();
 const deps:EffortHelperPoolDeps={ready:()=>null,ops:()=>'ops_project',
  start:async(agent,_target,prompt)=>{const id=agent+'_'+(++n);live.add(id);log.push(`start ${agent}${prompt?' with job':''}`);return id;},
  running:id=>live.has(id),awaitsAnswer:async()=>false,
  send:async(id,text)=>{log.push(`send ${id} ${text.includes('operation=claim')}`);},
  close:async id=>{live.delete(id);log.push('close '+id);},id:()=>'submission_'+(++n),now:()=>now,sleep:async ms=>{log.push('wait '+ms);now+=ms;},...over};
 return {pool:new EffortHelperPool(deps),log,live,advance:(ms:number)=>now+=ms};
}
const job=(helper:'claude'|'codex'):EffortHelperJobView=>({jobId:'ej_'+'b'.repeat(32),helper,bundleId:helper==='codex'?claudeApp:'com.openai.codex',phase:'planning',requested:'high',state:'queued',createdAt:1});

test('the pool keeps two idle helpers, types a job only into a ready one, and starts a missing one with the job',async()=>{
 const p=pool();await p.pool.ensure();
 expect(p.log).toEqual(['start claude','start codex']);expect(p.pool.status().map(s=>s.state)).toEqual(['running','running']);
 expect(p.pool.owns('claude_1')).toBe(true);expect(p.pool.owns('other')).toBe(false);
 // Just started: it waits for the CLI to draw its input box before typing.
 expect(await p.pool.dispatch(job('codex'))).toBe('sent');expect(p.log.slice(2)).toEqual([`wait ${EFFORT_HELPER_BOOT_MS}`,'send codex_2 true']);
 // A closed helper is not restarted by a timer; its next job starts it with the job as the launch prompt.
 p.live.delete('claude_1');expect(await p.pool.dispatch(job('claude'))).toBe('sent');expect(p.log.at(-1)).toBe('start claude with job');
 await p.pool.stop();expect(p.live.size).toBe(0);
});

test('the pool sends nothing into a question screen and reports an uncertain delivery as unknown',async()=>{
 const asking=pool({awaitsAnswer:async()=>true});await asking.pool.ensure();asking.advance(EFFORT_HELPER_BOOT_MS);
 expect(await asking.pool.dispatch(job('codex'))).toBe('not-sent');expect(asking.log.some(l=>l.startsWith('send'))).toBe(false);
 const refused=pool({send:async()=>{throw Object.assign(Error('no'),{code:'AGENTSTOZ_USE_WORKROOM_INSTRUCTION_NOT_SENT'});}});await refused.pool.ensure();refused.advance(EFFORT_HELPER_BOOT_MS);
 expect(await refused.pool.dispatch(job('codex'))).toBe('not-sent');
 const unclear=pool({send:async()=>{throw Object.assign(Error('?'),{code:'AGENTSTOZ_USE_WORKROOM_REUSE_OUTCOME_UNKNOWN'});}});await unclear.pool.ensure();unclear.advance(EFFORT_HELPER_BOOT_MS);
 expect(await unclear.pool.dispatch(job('codex'))).toBe('unknown');
 const noOps=pool({ops:()=>null});expect(noOps.pool.unavailable()).toContain('OPS');await noOps.pool.ensure();expect(noOps.log).toEqual([]);
 expect(await noOps.pool.dispatch(job('codex'))).toBe('not-sent');
});

test('after launch the pool retries until both helpers started once, says why not, and never reopens a closed one',async()=>{
 let ready:string|null='AgentsToZ Control이 연결되지 않아';let codexFails=true;
 const p=pool({ready:()=>ready,start:async(agent,_t,prompt)=>{if(agent==='codex'&&codexFails)throw Error('codex 실행 파일이 없습니다');const id=agent+'_x';p.live.add(id);p.log.push('start '+agent+(prompt?' with job':''));return id;}});
 // Control is still reconnecting after an update: nothing starts and the reason comes back for the log.
 expect(await p.pool.ensure({boot:true})).toContain('Control');expect(p.log).toEqual([]);expect(p.pool.booted()).toBe(false);
 // Ready, but one helper's start fails: the other is up, the failure is the reason, the boot is not over.
 ready=null;expect(await p.pool.ensure({boot:true})).toBe('codex 실행 파일이 없습니다');expect(p.pool.booted()).toBe(false);
 // The person closes the Claude helper meanwhile: the next boot try only retries Codex.
 p.live.delete('claude_x');codexFails=false;
 expect(await p.pool.ensure({boot:true})).toBeNull();expect(p.log).toEqual(['start claude','start codex']);expect(p.pool.booted()).toBe(true);
 // Turning the switch on again (no boot flag) is the person asking for both: the closed one opens.
 await p.pool.ensure();expect(p.log.at(-1)).toBe('start claude');
});

test('the shared instructions delegate own-app adjustments and keep another app grant-bound',()=>{
 const flat=(MODEL_EFFORT_ADVICE_POLICY+MODEL_EFFORT_CONTROL_PROCEDURE).replace(/\s+/g,' ');
 const own=flat.indexOf("its own desktop app's effort; AgentsToZ delegates to a helper Workroom.");
 const other=flat.indexOf("Another app's conversation requires its exact name and a valid grant.");
 expect(own).toBeGreaterThan(-1);
 expect(other).toBeGreaterThan(own);
 expect(flat).toContain('Pass the app bundleId and the exact conversation name when known.');
 expect(flat).toContain('The asking AI continues its work while the helper Workroom acts.');
});

test('through the runtime: the own app goes to the helper, the panel sees the job, and the switch closes the helpers',async()=>{
 const {ComputerUseRuntime}=await import('../src/computerUseRuntime');
 const {ComputerUseRecovery}=await import('../src/computerUseRecovery');
 const {computerUseEffortSwitchMemory}=await import('../src/computerUseEffortSwitch');
 const recovery=new ComputerUseRecovery(':memory:'),native:string[]=[],switched:string[]=[],dispatched:string[]=[];
 const channel={available:true,dispose(){},retire(){},async request(body:any):Promise<any>{native.push(body.operation);return {success:true};}};
 const runtime=new ComputerUseRuntime(channel,recovery,{callerHost:async()=>insideClaude,effortSwitch:computerUseEffortSwitchMemory()});
 runtime.setEffortHelper({dispatch:async job=>{dispatched.push(job.helper);return 'sent';},unavailable:()=>null,
  ensure:async()=>{switched.push('ensure');},stop:async()=>{switched.push('stop');},status:()=>[{agent:'claude',state:'running'},{agent:'codex',state:'running'}]});
 try{
  const asked=await runtime.agent('3'.repeat(64),'claude-app',{operation:'effort-boundary',requestId:'phase_0001',phase:'implementation',context:'구현',bundleId:claudeApp});
  expect(asked.helperJob).toMatchObject({helper:'codex',requested:'medium',state:'sending'});
  await settle();expect(dispatched).toEqual(['codex']);
  // Nothing reached Control for the asking AI's own app.
  expect(native.filter(o=>/observe|click|capture/.test(o))).toEqual([]);
  const status=await runtime.manage({operation:'effort-status'}) as any;
  expect(status.helperJobs.at(-1)).toMatchObject({helper:'codex',state:'sent'});expect(status.helpers).toHaveLength(2);
  await runtime.manage({operation:'effort-switch',enabled:false,expectedRevision:status.automatic.revision});
  expect(switched).toEqual(['stop']);
  // A job already sent is cancelled too: the helper's claim of it is answered «already ended».
  expect(((await runtime.manage({operation:'effort-status'})) as any).helperJobs.at(-1)).toMatchObject({state:'cancelled',reason:'switch-off'});
 }finally{runtime.dispose();recovery.close();}
});

test('after a restart the standing allowance is read from Control before the helpers decide that access is off',async()=>{
 const {ComputerUseRuntime}=await import('../src/computerUseRuntime');
 const {ComputerUseRecovery}=await import('../src/computerUseRecovery');
 const {computerUseEffortSwitchMemory}=await import('../src/computerUseEffortSwitch');
 const {COMPUTER_USE_SCOPE_OPERATIONS}=await import('../src/computerUseScopeProtocol');
 const recovery=new ComputerUseRecovery(':memory:'),asked:string[]=[];
 const channel={available:true,dispose(){},retire(){},async request(body:any):Promise<any>{asked.push(body.operation);
  if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations:[...COMPUTER_USE_SCOPE_OPERATIONS],accessibility:true,screenRecording:true,secureInput:false,owner:{pid:42,start:'1234'},standingScopes:['desktop'],standing:{scope:{kind:'desktop'},since:Date.now()-1000}};
  return {success:true};}};
 const runtime=new ComputerUseRuntime(channel,recovery,{callerHost:async()=>insideClaude,effortSwitch:computerUseEffortSwitchMemory()});
 try{
  // Nobody has read Control yet: the access switch alone says off.
  expect(runtime.effortHelperReady()).toContain('컴퓨터 유즈가 꺼져');
  await runtime.refreshStanding();expect(asked).toEqual(['scope-status']);
  expect(runtime.effortHelperReady()).toBeNull();
  // Once known to be on, it is not read again.
  await runtime.refreshStanding();expect(asked).toEqual(['scope-status']);
 }finally{runtime.dispose();recovery.close();}
});

test('after a restart an AI\'s first effort-status reads the standing allowance instead of telling the person access is off',async()=>{
 // 2026-12-14 (v4379 real run): right after an install the first status said 「컴퓨터 유즈가 꺼져 있어 … 켜 주세요」 (access-off)
 // although the standing allowance was on: only a boundary read Control first. The person would have been asked for nothing.
 const {ComputerUseRuntime}=await import('../src/computerUseRuntime');
 const {ComputerUseRecovery}=await import('../src/computerUseRecovery');
 const {computerUseEffortSwitchMemory}=await import('../src/computerUseEffortSwitch');
 const {COMPUTER_USE_SCOPE_OPERATIONS}=await import('../src/computerUseScopeProtocol');
 const recovery=new ComputerUseRecovery(':memory:');
 const channel={available:true,dispose(){},retire(){},async request(body:any):Promise<any>{
  if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations:[...COMPUTER_USE_SCOPE_OPERATIONS],accessibility:true,screenRecording:true,secureInput:false,owner:{pid:42,start:'1234'},standingScopes:['desktop'],standing:{scope:{kind:'desktop'},since:Date.now()-1000}};
  return {success:true};}};
 const runtime=new ComputerUseRuntime(channel,recovery,{callerHost:async()=>insideClaude,effortSwitch:computerUseEffortSwitchMemory()});
 try{
  const status=await runtime.agent('5'.repeat(64),'paseo-app',{operation:'effort-status'});
  expect(status.readiness).toMatchObject({access:'on'});
  expect(status.readiness.blocked).toBeUndefined();
  expect(status.personLine).toBeUndefined();
 }finally{runtime.dispose();recovery.close();}
});

// Effort coverage audit slice 1 (2026-12-12): the Paseo boundary was refused because the Main link had closed after an
// update (restartRequired) and nobody was told. The refusal now names the cause, carries the person's one sentence and
// readiness, and stays in the attention ledger — code, app, conversation and time only, never the request text.
test('a closed Main link: status says reopen with a personLine, the refusal carries it, and the ledger keeps no request text',async()=>{
 const {ComputerUseRuntime}=await import('../src/computerUseRuntime');
 const {ComputerUseRecovery}=await import('../src/computerUseRecovery');
 const {computerUseEffortSwitchMemory}=await import('../src/computerUseEffortSwitch');
 const {EFFORT_ATTENTION_PERSON_LINES,EFFORT_RESTART_REQUIRED_TEXT,EffortRefusal}=await import('../src/computerUseEffortAttention');
 const {handleComputerUse}=await import('../src/computerUseApi');
 const {effortRefusalData}=await import('../src/computerUseEffortMcp');
 const recovery=new ComputerUseRecovery(':memory:');
 const channel={available:true,dispose(){},retire(){},async request():Promise<any>{return {success:true};}};
 const runtime=new ComputerUseRuntime(channel,recovery,{callerHost:async()=>insideClaude,effortSwitch:computerUseEffortSwitchMemory()});
 const dispatched:string[]=[];
 runtime.setEffortHelper({dispatch:async job=>{dispatched.push(job.jobId);return 'sent';},unavailable:()=>runtime.effortHelperReady(),
  ensure:async()=>{},stop:async()=>{},status:()=>[]});
 const instance='4'.repeat(64),secret='고객 비밀 문맥 3f9a';
 try{
  // The link closes (an update): only reopening the app makes it again.
  channel.available=false;
  expect(runtime.effortHelperReady()).toBe(EFFORT_RESTART_REQUIRED_TEXT);
  const status=await runtime.agent(instance,'paseo-app',{operation:'effort-status'});
  expect(status.automatic.enabled).toBe(true);
  expect(status.readiness).toMatchObject({control:'unavailable',restartRequired:true,blocked:'restart-required'});
  expect(status.personLine).toBe(EFFORT_ATTENTION_PERSON_LINES['restart-required']);
  expect(status.personLine).toContain('⌘Q');
  expect(status.guidance).toContain('boundary를 보내면 거절됩니다');
  const refused=await runtime.agent(instance,'paseo-app',{operation:'effort-boundary',requestId:'phase_0001',phase:'planning',context:secret,bundleId:claudeApp,conversation:'에포트 대화'}).then(()=>null,e=>e);
  expect(refused).toBeInstanceOf(EffortRefusal);
  expect(refused.message).toBe(EFFORT_RESTART_REQUIRED_TEXT);
  expect(refused.data).toMatchObject({code:'restart-required',personLine:EFFORT_ATTENTION_PERSON_LINES['restart-required'],readiness:{restartRequired:true,blocked:'restart-required'}});
  expect(dispatched).toEqual([]);
  // The same boundary again is one ledger row with a count, not a second row.
  await runtime.agent(instance,'paseo-app',{operation:'effort-boundary',requestId:'phase_0002',phase:'implementation',context:secret,bundleId:claudeApp,conversation:'에포트 대화'}).catch(()=>{});
  const managed=await runtime.manage({operation:'effort-status'}) as any;
  expect(managed.readiness).toMatchObject({restartRequired:true,blocked:'restart-required'});
  expect(managed.attention).toEqual([expect.objectContaining({code:'restart-required',source:'boundary',bundleId:claudeApp,conversation:'에포트 대화',phase:'implementation',count:2})]);
  expect(JSON.stringify(managed)).not.toContain(secret);
  // On the wire: the sidecar answer carries data, and the MCP side keeps only a known code, its own sentence and readiness.
  const response=await handleComputerUse(new Request('http://127.0.0.1/api/computer-use',{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({operation:'effort-boundary',requestId:'phase_0003',phase:'planning',context:secret,bundleId:claudeApp,conversation:'에포트 대화'})}),
   ()=>({agent:(i:unknown,l:unknown,b:unknown)=>runtime.agent(instance,'paseo-app',b)}) as any,{agent:true,authorized:true});
  const wire=await response.json() as any;
  expect(response.status).toBe(400);
  expect(wire).toMatchObject({success:false,error:EFFORT_RESTART_REQUIRED_TEXT,data:{code:'restart-required'}});
  expect(effortRefusalData(wire.data)).toEqual({code:'restart-required',personLine:EFFORT_ATTENTION_PERSON_LINES['restart-required'],
   readiness:{control:'unavailable',access:'off',restartRequired:true,helper:'unavailable',blocked:'restart-required'}});
  expect(effortRefusalData({code:'made-up',personLine:'x'})).toBeUndefined();
  expect(effortRefusalData({code:'restart-required',personLine:'injected text',readiness:{note:'x'.repeat(50),restartRequired:true}}))
   .toEqual({code:'restart-required',personLine:EFFORT_ATTENTION_PERSON_LINES['restart-required'],readiness:{restartRequired:true}});
 }finally{runtime.dispose();recovery.close();}
});

test('a Mac that never had Control says Control, not reopen; the switch off is recorded for a boundary only',async()=>{
 const {ComputerUseRuntime}=await import('../src/computerUseRuntime');
 const {ComputerUseRecovery}=await import('../src/computerUseRecovery');
 const {computerUseEffortSwitchMemory}=await import('../src/computerUseEffortSwitch');
 const {EFFORT_CONTROL_UNAVAILABLE_TEXT}=await import('../src/computerUseEffortAttention');
 const recovery=new ComputerUseRecovery(':memory:');
 const channel={available:false,dispose(){},retire(){},async request():Promise<any>{return {success:false};}};
 const runtime=new ComputerUseRuntime(channel,recovery,{callerHost:async()=>insideClaude,effortSwitch:computerUseEffortSwitchMemory()});
 runtime.setEffortHelper({dispatch:async()=>'sent',unavailable:()=>runtime.effortHelperReady(),ensure:async()=>{},stop:async()=>{},status:()=>[]});
 try{
  expect(runtime.effortHelperReady()).toBe(EFFORT_CONTROL_UNAVAILABLE_TEXT);
  const status=await runtime.agent('5'.repeat(64),'x',{operation:'effort-status'});
  expect(status.readiness).toMatchObject({restartRequired:false,blocked:'control-unavailable'});
  const s0=await runtime.manage({operation:'effort-status'}) as any;
  await runtime.manage({operation:'effort-switch',enabled:false,expectedRevision:s0.automatic.revision});
  const off=await runtime.agent('5'.repeat(64),'x',{operation:'effort-status'});
  expect(off.personLine).toBeUndefined();
  await expect(runtime.agent('5'.repeat(64),'x',{operation:'effort-boundary',requestId:'phase_0001',phase:'planning',context:'설계',bundleId:claudeApp,conversation:'에포트 대화'})).rejects.toThrow('꺼져 있습니다');
  const managed=await runtime.manage({operation:'effort-status'}) as any;
  expect(managed.attention.map((row:any)=>[row.code,row.conversation])).toEqual([['switch-off','에포트 대화']]);
 }finally{runtime.dispose();recovery.close();}
});

test('helper holds and failures go to the ledger: not front, not sent, unknown delivery (never resent), not claimed; it keeps 32 rows',async()=>{
 const {EffortAttentionLedger,EFFORT_ATTENTION_LIMIT}=await import('../src/computerUseEffortAttention');
 const notFront=fixture({front:'com.apple.finder'});
 const {jobId}=(await notFront.boundary('phase_0001','planning','설계',{bundleId:claudeApp,conversation:'에포트 대화'})).helperJob;
 await notFront.help({operation:'effort-claim',jobId});
 expect(notFront.host.attention().map(row=>row.code)).toEqual(['target-not-front']);
 const notSent=fixture({delivery:async()=>'not-sent'});
 await notSent.boundary('phase_0001','planning','설계',{bundleId:claudeApp,conversation:'에포트 대화'});await settle();
 expect(notSent.host.attention().map(row=>row.code)).toEqual(['helper-not-sent']);
 const unknown=fixture({delivery:async()=>'unknown'});
 await unknown.boundary('phase_0001','planning','설계',{bundleId:claudeApp,conversation:'에포트 대화'});await settle();
 expect(unknown.host.attention().map(row=>row.code)).toEqual(['delivery-unknown']);
 // Unclaimed for longer than the wait: expired and recorded, and nothing was sent again.
 unknown.advance(181_000);await unknown.host.agent('asker_1',{operation:'effort-status'},unknown.call,insideClaude);
 expect(unknown.host.attention().map(row=>row.code)).toEqual(['delivery-unknown','not-claimed']);
 expect(unknown.jobs).toHaveLength(1);
 // A verification phase changes nothing: a hold, said once.
 const next=fixture();
 await next.boundary('phase_0001','verification','확인',{bundleId:claudeApp,conversation:'에포트 대화'});
 expect(next.host.attention().map(row=>row.code)).toEqual(['next-request-unknown']);
 const ledger=new EffortAttentionLedger(()=>1);
 for(let i=0;i<40;i++)ledger.note({code:'target-not-front',source:'boundary',bundleId:claudeApp,conversation:'대화 '+i});
 expect(ledger.list()).toHaveLength(EFFORT_ATTENTION_LIMIT);expect(EFFORT_ATTENTION_LIMIT).toBe(32);
 expect(ledger.list()[0]!.conversation).toBe('대화 8');
});

test('a protected window in front keeps the job claimed for a few retries instead of holding it',async()=>{
 // 2026-12-13 (v4333 real run): another app's permission dialog was in front and the job held at its first read.
 const f=fixture();const {jobId}=(await f.boundary()).helperJob;let blocked=true,reads=0;
 const call=async(body:any)=>{if(body.operation==='scope-observe'&&!body.elements&&blocked){reads++;throw Error('화면을 읽지 못했습니다: protected-foreground');}return f.call(body);};
 const claim=()=>f.host.agent('helper_1',{operation:'effort-claim',jobId},call,agentsToZ);
 for(let i=0;i<3;i++){
  await expect(claim()).rejects.toThrow('보호된 창');
  expect(f.host.helperJobs().at(-1)).toMatchObject({state:'claimed',reason:'protected-foreground'});
 }
 expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(0);
 // The person answers the dialog: the next claim reads the screen and the phase goes on.
 blocked=false;const seen=await claim();expect(seen.task.state).toBe('observing');expect(reads).toBe(3);
 expect((await f.report(jobId,seen)).success).toBe(true);expect(f.host.helperJobs().at(-1)!.reason).not.toBe('protected-foreground');
 // A job whose dialog stays: the fifth refusal holds it as before.
 const g=fixture();const other=(await g.boundary()).helperJob.jobId;
 const stuck=async(body:any)=>{if(body.operation==='scope-observe'&&!body.elements)throw Error('화면을 읽지 못했습니다: protected-foreground');return g.call(body);};
 for(let i=0;i<3;i++)await expect(g.host.agent('helper_1',{operation:'effort-claim',jobId:other},stuck,agentsToZ)).rejects.toThrow('보호된 창');
 // The fourth refusal — the one the helper is told to stop at — holds the job, so the helper's next job is sent.
 await expect(g.host.agent('helper_1',{operation:'effort-claim',jobId:other},stuck,agentsToZ)).rejects.toThrow('protected-foreground');
 expect(g.host.helperJobs().at(-1)).toMatchObject({state:'held',reason:'observation-unavailable'});
});
