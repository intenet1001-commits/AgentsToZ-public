import {expect,test} from 'bun:test';
import type {BindCodexDesktopTurn} from '../src/computerUseEffortCodexTurn';
import {ComputerUseEffort} from '../src/computerUseEffort';
import {computerUseEffortMcpRequest,COMPUTER_USE_EFFORT_MCP_TOOL} from '../src/computerUseEffortMcp';
import {desktopModelProvider,desktopSelectionGuide,desktopProviderId,desktopProviderIdAnyApp,desktopSelectionProvider,sameDesktopProvider} from '../src/computerUseEffortDesktopSelection';
import {ComputerUseMcpConnection,computerUseMcpResult} from '../src/computerUseMcp';
import {ComputerUseRecovery} from '../src/computerUseRecovery';
import {ComputerUseRuntime} from '../src/computerUseRuntime';
import {computerUseEffortConfirmedMemory,computerUseEffortOwnPicksMemory,computerUseEffortStopsMemory,computerUseEffortSwitchMemory,parseComputerUseEffortConfirmed,parseComputerUseEffortOwnPicks,type ComputerUseEffortConfirmedStore,type ComputerUseEffortOwnPicksStore,type ComputerUseEffortStopsStore} from '../src/computerUseEffortSwitch';
const bundleId='com.anthropic.claudefordesktop',connectionId='controller_1',grant='a'.repeat(64);
// 2026-11-06: the person's one switch replaces the per-connection form; the AI names the app and conversation itself.
const target={bundleId,conversation:'테스트 대화'};
function fixture(stops?:ComputerUseEffortStopsStore, bindClaude?:BindCodexDesktopTurn, model='same-model'){
 let now=1000000,selection='medium',picker=false,sequence=0,lose=false,block=false,moved=false,settled=false,epoch=1;
 const host=new ComputerUseEffort(()=>now,true,stops,undefined,bindClaude),calls:any[]=[];
 const call=async(body:any):Promise<any>=>{calls.push(body);
  if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch,scope:{kind:'desktop'},owner:'agent'}]};
  if(body.operation==='scope-observe')return {success:true,epoch,observationId:'observation_'+(++sequence),observation:{foreground:{bundleId:block?'com.other':bundleId},applications:[{id:'target_app',bundleId}]},image:{data:'AAAA',mediaType:'image/jpeg',width:100,height:100}};
  if(body.operation==='scope-click'){if(lose)throw Error('lost response');
   if(moved){moved=false;return {success:true,receipt:{state:'refused',requestId:body.requestId,guardReason:'target-changed'}};}if(body.x===10)picker=true;else{selection=body.x===30?'low':'high';picker=false;}return {success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}};}
  if(body.operation==='scope-receipt')return {success:true,receipt:{state:settled?'dispatched-unverified':'unknown',requestId:body.requestId}};
  return {success:true,receipt:{state:'confirmed',requestId:body.requestId}};
 };
 const send=(body:any)=>host.agent(connectionId,body,call);
 const begin=(requestId='phase_0001',phase='planning',context='설계',to:Record<string,string>=target)=>send({operation:'effort-boundary',requestId,phase,context,...to});
 const report=(taskId:string,seen:any,finish=false,extra={})=>send({operation:'effort-report',taskId,observationId:seen.observationId,conversation:'테스트 대화',model,effort:selection,composerEmpty:true,pickerOpen:picker,finish,...extra});
 const click=(taskId:string,seen:any,x:number)=>send({operation:'effort-action',taskId,action:{operation:'click',requestId:'action_'+sequence+'_'+x,observationId:seen.observationId,displayId:'display_fixture',x,y:10,button:'left',clickCount:1,axOnly:true}});
 return {host,calls,call,send,begin,report,click,advance:(ms:number)=>now+=ms,lose:()=>lose=true,block:()=>block=true,refuseMovedClickOnce:()=>moved=true,settleReceipt:()=>settled=true,rotateGrant:()=>epoch++,get selection(){return selection;}};
}
test('Jev routes one local desktop boundary through the same host for direct and own-app changes',async()=>{
 const f=fixture();
 const seen:string[]=[];
 f.host.setJevEffort(async text=>{seen.push(text);return 'high';});
 const context='Find problems in the settings panel and fix the missing action.';
 const boundary={operation:'effort-boundary',requestId:'jev_desktop_01',phase:'implementation',context,...target};
 const direct={state:'known',bundleIds:['com.openai.codex']} as const;
 expect((await f.host.agent(connectionId,boundary,f.call,direct)).task.requested).toBe('high');
 await f.host.agent(connectionId,boundary,f.call,direct);
 expect(seen).toEqual([context]);
 const g=fixture();
 g.host.setHelper({dispatch:async()=> 'sent'});
 g.host.setJevEffort(async text=>{seen.push(text);return 'low';});
 const own={state:'known',bundleIds:[bundleId]} as const;
 const delegated=await g.host.agent(connectionId,{...boundary,requestId:'jev_desktop_02'},g.call,own);
 expect(delegated.helperJob.requested).toBe('low');
 expect(seen).toEqual([context,context]);
 const h=fixture();
 h.host.setJevEffort(async text=>{seen.push(text);return 'high';});
 expect((await h.host.agent(connectionId,{...boundary,requestId:'jev_desktop_03'},h.call)).task.requested).toBe('medium');
 expect(seen).toEqual([context,context]);
});

const jevTestContext='Find problems in the settings panel and fix the missing action.';
const jevTestCaller={state:'known',bundleIds:['com.openai.codex']} as const;

test('a pending desktop Jev judgment cannot determine a different request with the same ID',async()=>{
 const f=fixture();
 const waiting=Promise.withResolvers<void>(),judgment=Promise.withResolvers<'low'>();
 let calls=0;
 f.host.setHelper({dispatch:async()=> 'sent'});
 f.host.setJevEffort(async()=>{calls++;waiting.resolve();return judgment.promise;});
 const own={state:'known',bundleIds:[bundleId]} as const;
 const request={operation:'effort-boundary',requestId:'jev_inflight_scope',phase:'implementation',context:jevTestContext,...target};
 const original=f.host.agent(connectionId,request,f.call,own);
 await waiting.promise;
 try{
  await expect(f.host.agent(connectionId,{...request,conversation:'다른 대화'},f.call,own)).rejects.toThrow('같은 요청 ID의 내용이 다릅니다');
 }finally{judgment.resolve('low');}
 expect((await original).helperJob).toMatchObject({conversation:target.conversation,requested:'low'});
 expect(calls).toBe(1);
});

test('turning off Jev during the desktop screen read returns the local tier',async()=>{
 const f=fixture();
 let epoch:number|null=1;
 f.host.setJevEffort(Object.assign(async()=> 'low' as const,{activeEpoch:()=>epoch}));
 const observed=await f.host.agent(connectionId,{operation:'effort-boundary',requestId:'jev_while_observing',phase:'implementation',context:jevTestContext,...target},async body=>{
  if(body.operation==='scope-observe')epoch=null;
  return f.call(body);
 },jevTestCaller);
 expect(observed.task.requested).toBe('medium');
 expect(f.calls.some(body=>body.operation==='scope-click')).toBe(false);
});

test('a revoked desktop decision refreshes the same phase before its first picker input',async()=>{
 const f=fixture();
 let epoch=1,decisions=0,recheck=false;
 f.host.setJevEffort(Object.assign(async()=>{decisions++;return 'low' as const;},{activeEpoch:()=>epoch}));
 const request={operation:'effort-boundary',requestId:'jev_before_input',phase:'implementation',context:jevTestContext,...target};
 const seen=await f.host.agent(connectionId,request,f.call,jevTestCaller);
 expect(seen.task.requested).toBe('low');
 await f.report(seen.task.requestId,seen);
 recheck=true;
 const next=await f.host.agent(connectionId,{operation:'effort-action',taskId:seen.task.requestId,
  action:{operation:'click',requestId:'jev_stale_action',observationId:seen.observationId,displayId:'display_fixture',x:10,y:10,button:'left',clickCount:1,axOnly:true}},async body=>{
  if(recheck&&body.operation==='scope-status'){epoch++;recheck=false;}
  return f.call(body);
 });
 expect(next).toMatchObject({inputDispatched:false,task:{requestId:seen.task.requestId,requested:'medium',actions:0}});
 expect(next.observationId).not.toBe(seen.observationId);
 expect((await f.report(seen.task.requestId,next,true)).task.state).toBe('screen-observed');
 expect((await f.host.agent(connectionId,request,f.call,jevTestCaller)).task.requested).toBe('medium');
 expect(f.calls.some(body=>body.operation==='scope-click')).toBe(false);
 expect(decisions).toBe(1);
});

test('a queued desktop helper keeps its job and uses the local tier after Jev is turned off',async()=>{
 const f=fixture();
 let epoch:number|null=1;
 f.host.setHelper({dispatch:async()=> 'sent'});
 f.host.setJevEffort(Object.assign(async()=> 'high' as const,{activeEpoch:()=>epoch}));
 const queued=await f.host.agent(connectionId,{operation:'effort-boundary',requestId:'jev_queued_phase',phase:'implementation',context:jevTestContext,...target},f.call,{state:'known',bundleIds:[bundleId]});
 expect(queued.helperJob.requested).toBe('high');
 epoch=null;
 const claimed=await f.host.agent('helper_jev',{operation:'effort-claim',jobId:queued.helperJob.jobId},f.call,jevTestCaller);
 expect(claimed).toMatchObject({helperJob:{jobId:queued.helperJob.jobId,requested:'medium'},task:{requestId:queued.helperJob.jobId,requested:'medium'}});
 expect(f.calls.some(body=>body.operation==='scope-click')).toBe(false);
});

test('refreshing a revoked Jev choice discards its uncommitted automatic model pair',async()=>{
 const current={model:'Sonnet 5.5',modelId:'claude-sonnet-5-5'},chosen={model:'Opus 5.5',modelId:'claude-opus-5-5'};
 const f=fixture(undefined,async()=>({starting:{model:current.modelId,effort:'medium',turnId:'fixture-turn',observedAt:1},
  modelPair:tier=>tier==='high'?{current,selected:chosen}:null,
  mark:()=>()=>({state:'awaiting-next-request'})}),current.model);
 let epoch:number|null=1;
 f.host.setJevEffort(Object.assign(async()=> 'high' as const,{activeEpoch:()=>epoch}));
 const seen=await f.host.agent(connectionId,{operation:'effort-boundary',requestId:'jev_model_pair',phase:'implementation',context:jevTestContext,
  automaticModel:true,...target},f.call,jevTestCaller);
 const first=await f.report(seen.task.requestId,seen,false,{provider:'anthropic'});
 expect(first.task.selection).toMatchObject({...chosen,effort:'high'});
 epoch=null;
 const next=await f.click(seen.task.requestId,seen,10);
 expect(next).toMatchObject({inputDispatched:false,task:{requested:'medium',actions:0}});
 expect(next.task.selection).toBeUndefined();
 expect((await f.report(seen.task.requestId,next,true,{provider:'anthropic'})).task.state).toBe('screen-observed');
 expect(f.calls.some(body=>body.operation==='scope-click')).toBe(false);
});

test('a switch change does not replace the decision for a desktop picker already in use',async()=>{
 const f=fixture();
 let epoch:number|null=1;
 f.host.setJevEffort(Object.assign(async()=> 'low' as const,{activeEpoch:()=>epoch}));
 const seen=await f.host.agent(connectionId,{operation:'effort-boundary',requestId:'jev_picker_started',phase:'implementation',context:jevTestContext,...target},f.call,jevTestCaller);
 await f.report(seen.task.requestId,seen);
 await f.click(seen.task.requestId,seen,10);
 epoch=null;
 const picker=await f.send({operation:'effort-observe',taskId:seen.task.requestId});
 expect(picker.task.requested).toBe('low');
 await f.report(seen.task.requestId,picker);
 await f.click(seen.task.requestId,picker,30);
 const closed=await f.send({operation:'effort-observe',taskId:seen.task.requestId});
 expect((await f.report(seen.task.requestId,closed,true)).task).toMatchObject({state:'screen-observed',requested:'low',actions:2});
 expect(f.selection).toBe('low');
});
test('inferred Codex model selection is tied to the native thread before its desktop helper may act', async () => {
 const bundleId='com.openai.codex',conversation='Full title from a phone-opened conversation';
 const threadId='01800000-0000-7000-8000-000000000091',otherId='01800000-0000-7000-8000-000000000092';
 const current={model:'Astra',modelId:'gpt-6.3-astra'}, selected={model:'Sol',modelId:'gpt-6.3-sol'};
 let indexedThread=otherId, present=true, observed=0;
 const bind:BindCodexDesktopTurn=async()=>({sessionId:indexedThread,
   starting:{turnId:'turn-start',model:current.modelId,effort:'high',observedAt:0},
   modelPair:()=>({current,selected}),
   mark:()=>present?()=>({state:'awaiting-next-request'}):null});
 const host=new ComputerUseEffort(Date.now,true,undefined,bind);
 host.setHelper({dispatch:async()=> 'sent'});
 const owner={state:'known',bundleIds:[bundleId]} as const;
 const helper={state:'known',bundleIds:[]} as const;
 const calls:string[]=[];
 const call=async(body:Record<string,any>)=>{
   calls.push(body.operation);
   if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'desktop'},owner:'agent'}]};
   if(body.operation==='scope-observe')return {success:true,observationId:'phone_screen_'+ ++observed,
     epoch:1,observation:{foreground:{bundleId},applications:[{id:'target_app',bundleId}]},
     image:{data:'AAAA',mediaType:'image/jpeg',width:100,height:100}};
   throw Error('the picker should not receive this input');
 };
 const boundary={operation:'effort-boundary',requestId:'phone_thread_01',phase:'implementation',context:'Implement the result',bundleId,conversation,codexThreadId:threadId,automaticModel:true};
 expect(await host.agent('unrelated',boundary,call,helper)).toMatchObject({skipped:'target-unconfirmed'});
 const ask=async(requestId:string)=>{
   const job=(await host.agent('phone_owned',{...boundary,requestId},call,owner)).helperJob;
   return host.agent('phone_helper',{operation:'effort-claim',jobId:job.jobId},call,helper);
 };
 const report=(seen:any)=>host.agent('phone_helper',{operation:'effort-report',taskId:seen.task.requestId,observationId:seen.observationId,
   conversation,model:'Astra',effort:'high',composerEmpty:true,pickerOpen:false,finish:false,running:false},call,helper);
 expect(await report(await ask('phone_thread_01'))).toMatchObject({task:{state:'held',reason:'target-unconfirmed'}});
 indexedThread=threadId;
 const seen=await ask('phone_thread_02');
 expect(await report(seen)).toMatchObject({task:{state:'observing',selection:{...selected,effort:'medium'}}});
 present=false;
 await expect(host.agent('phone_helper',{operation:'effort-action',taskId:seen.task.requestId,selectionAction:'open-picker',
   action:{operation:'click',observationId:seen.observationId,requestId:'phone_picker_01',displayId:'display_fixture',x:10,y:10,button:'left',clickCount:1}},call,helper))
   .rejects.toThrow('원래 Codex 대화의 실행 기록');
 expect(calls).not.toContain('scope-click');
});

test('phase workflow dispatches native CU actions and observes high then low without model changes',async()=>{
 const f=fixture();let seen=await f.begin();expect(seen.task.requested).toBe('high');await f.report('phase_0001',seen);
 await f.click('phase_0001',seen,10);seen=await f.send({operation:'effort-observe',taskId:'phase_0001'});await f.report('phase_0001',seen);
 await f.click('phase_0001',seen,20);seen=await f.send({operation:'effort-observe',taskId:'phase_0001'});expect(f.selection).toBe('high');
 const done=await f.report('phase_0001',seen,true);expect(done.task.state).toBe('screen-observed');expect(done.verification).toBe('agent-screen-observation');
 expect(done.conversationContext).toEqual({id:'phase_0001',bundleId,model:'same-model',previousEffort:'medium',effort:'high',
   observedAt:1000000,verification:'agent-screen-observation',appliesFrom:'next-request',
   runtime:{state:'unavailable',reason:'runtime-adapter-unavailable'}});
 seen=await f.begin('phase_0002','handoff','완료 보고');expect(seen.task.requested).toBe('low');await f.report('phase_0002',seen);await f.click('phase_0002',seen,30);
 expect(seen.conversationContext).toEqual(done.conversationContext);
 seen=await f.send({operation:'effort-observe',taskId:'phase_0002'});expect((await f.report('phase_0002',seen,true)).task.report).toMatchObject({effort:'low',model:'same-model'});
 expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(3);
 expect(f.calls.some(c=>/type-text|request-approval|request-access/.test(c.operation))).toBe(false);
});

test('an inline screen report carries the hold reason and does not dispatch a click',async()=>{
 const f=fixture(),seen=await f.begin();
 const held=await f.send({operation:'effort-action',taskId:seen.task.requestId,
   screen:{conversation:target.conversation,model:'same-model',effort:'xhigh',composerEmpty:true,pickerOpen:false},
   action:{operation:'click',requestId:'preserved_01',observationId:seen.observationId,displayId:'display_fixture',x:10,y:10,button:'left',clickCount:1}});
 expect(held).toMatchObject({success:true,inputDispatched:false,task:{state:'held',reason:'preserved-current',actions:0}});
 expect(held.guidance).toContain('xhigh');
 expect(f.calls.some(c=>c.operation==='scope-click')).toBe(false);
});

test('a held picker accepts one guarded Escape on a fresh capture and unknown input accepts none',async()=>{
 const f=fixture(),taskId='phase_0001';
 let seen=await f.begin();
 await f.report(taskId,seen);
 await f.click(taskId,seen,10);
 const observe=()=>f.send({operation:'effort-observe',taskId});
 seen=await observe();
 await f.report(taskId,seen);
 const held=await f.send({operation:'effort-hold',taskId,reason:'option-unavailable'});
 expect(held.task).toMatchObject({state:'held',pickerMayBeOpen:true});
 expect(held.guidance).toContain('dismiss-picker');
 expect(f.host.hasUnsettledInput(connectionId)).toBe(false);
 const screen={...target,model:'same-model',effort:'medium',composerEmpty:true,pickerOpen:true};
 const {bundleId:_,...reported}=screen;
 const dismiss=(observationId:string,key='Escape',conversation=target.conversation)=>f.send({
  operation:'effort-action',taskId,selectionAction:'dismiss-picker',screen:{...reported,conversation},
  action:{operation:'key',key,modifiers:[],requestId:'dismiss_001',observationId},
 });
 await expect(dismiss(seen.observationId)).rejects.toThrow('새 관찰');
 seen=await observe();
 await expect(dismiss(seen.observationId,'ArrowDown')).rejects.toThrow('Escape만');
 await expect(dismiss(seen.observationId,'Escape','다른 대화')).rejects.toThrow('동일한 대화');
 expect((await dismiss(seen.observationId)).task).toMatchObject({state:'held',dismissal:'sent'});
 await expect(dismiss(seen.observationId)).rejects.toThrow('더 이상 입력');
 expect(f.calls.filter(c=>c.operation==='scope-key')).toEqual([{
  operation:'scope-key',key:'Escape',modifiers:[],requestId:'dismiss_001',observationId:seen.observationId,grant,epoch:1,
 }]);
 const g=fixture(),first=await g.begin();
 await g.report(taskId,first);
 g.lose();
 await expect(g.click(taskId,first,10)).rejects.toThrow('lost');
 await expect(g.send({operation:'effort-action',taskId,selectionAction:'dismiss-picker',screen:reported,
  action:{operation:'key',key:'Escape',modifiers:[],requestId:'dismiss_002',observationId:first.observationId},
 })).rejects.toThrow();
 expect(g.calls.some(c=>c.operation==='scope-key')).toBe(false);
});

test.each(['inline opening', 'stale open report'])('a settled %s permits one Escape from a new view of the same picker',async(kind)=>{
 const f=fixture(),taskId='phase_0001';
 let seen=await f.begin();
 const screen={conversation:target.conversation,model:'same-model',effort:'medium',composerEmpty:true,pickerOpen:true};
 const observe=()=>f.send({operation:'effort-observe',taskId});
 const receipt=()=>f.send({operation:'effort-receipt',taskId});
 const escape=(observationId:string)=>f.send({operation:'effort-action',taskId,selectionAction:'dismiss-picker',screen,
   action:{operation:'key',key:'Escape',modifiers:[],requestId:'dismiss_after_receipt',observationId}});
 if(kind==='inline opening'){
  await f.send({operation:'effort-action',taskId,screen:{...screen,pickerOpen:false},
   action:{operation:'click',requestId:'inline_open_01',observationId:seen.observationId,displayId:'display_fixture',x:10,y:10,button:'left',clickCount:1}});
  seen=await observe();
 }else{
  await f.report(taskId,seen);await f.click(taskId,seen,10);
  seen=await observe();await f.report(taskId,seen);f.advance(14_000);
 }
 const held=await f.send({operation:'effort-hold',taskId,reason:'option-unavailable'});
 expect(held.task.state).toBe('unknown');
 expect((await receipt()).task.state).toBe('unknown');
 await expect(escape(seen.observationId)).rejects.toThrow();
 expect(f.host.hasUnsettledInput(connectionId)).toBe(true);
 f.settleReceipt();
 const read=await receipt();
 expect(read.task).toMatchObject({state:'held',reason:'option-unavailable',pickerMayBeOpen:true});
 expect(read.guidance).toContain('dismiss-picker');
 expect(f.host.hasUnsettledInput(connectionId)).toBe(false);
 await expect(escape(seen.observationId)).rejects.toThrow('새 관찰');
 const fresh=await observe();
 expect((await escape(fresh.observationId)).task.dismissal).toBe('sent');
 await expect(escape(fresh.observationId)).rejects.toThrow();
 expect(f.calls.filter(c=>c.operation==='scope-key')).toHaveLength(1);
 expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(1);
});

test('receipt recovery cannot use a new grant or a hold caused by a changed target',async()=>{
 for(const reason of ['option-unavailable','target-changed']){
  const f=fixture(),taskId='phase_0001';
  let seen=await f.begin();
  await f.report(taskId,seen);await f.click(taskId,seen,10);
  seen=await f.send({operation:'effort-observe',taskId});await f.report(taskId,seen);f.advance(14_000);
  await f.send({operation:'effort-hold',taskId,reason});
  f.settleReceipt();
  const read=await f.send({operation:'effort-receipt',taskId});
  if(reason==='target-changed')expect(read.guidance).not.toContain('dismiss-picker');
  else {
   expect(read.guidance).toContain('dismiss-picker');
   f.rotateGrant();
  }
  await expect(f.send({operation:'effort-observe',taskId})).rejects.toThrow();
  expect(f.calls.some(c=>c.operation==='scope-key')).toBe(false);
 }
});

test('an expired read-only phase no longer prevents releasing or yielding a grant',async()=>{
 const f=fixture(),seen=await f.begin();
 expect(f.host.hasUnsettledInput(connectionId)).toBe(true);
 f.advance(600_001);
 expect(f.host.hasUnsettledInput(connectionId)).toBe(false);
 expect(f.calls.some(c=>c.operation==='scope-click'||c.operation==='scope-key')).toBe(false);
 expect((await f.begin('phase_0002')).task).toMatchObject({state:'observing',actions:0});
 expect(seen.task.actions).toBe(0);
});

test('a direct boundary whose first read meets a protected window can be sent again once the window is gone',async()=>{
 // 2026-12-14 (v4369 real run): the AgentsToZ window was in front when a direct boundary first read the screen. The refusal
 // said nothing was done, but the phase stayed held: the same requestId sent again answered 「이미 시작한 단계」 and the change never came.
 const f=fixture();let blocked=true;
 const call=async(b:any)=>{if(b.operation==='scope-observe'&&blocked)throw Error('화면을 읽지 못했습니다: protected-foreground');return f.call(b);};
 const boundary={operation:'effort-boundary',requestId:'phase_protected',phase:'planning',context:'설계',...target};
 const refused=await f.host.agent(connectionId,boundary,call).then(()=>'',(e:Error)=>e.message);
 expect(refused).toContain('같은 requestId로 이 boundary를 한 번 다시');
 // v4398: the AgentsToZ window itself in front after an install — the AI can bring the target forward on its own.
 expect(refused).toContain('agentstoz_use_computer_session observe');expect(refused).toContain('focus-app');expect(refused).toContain('사람이 답하도록');expect(refused).toContain('scope-app-unverifiable');
 expect(f.calls.some(c=>/click|key|type/.test(c.operation))).toBe(false);
 blocked=false;
 const seen=await f.host.agent(connectionId,boundary,call);
 expect(seen.task).toMatchObject({requestId:'phase_protected',state:'observing',actions:0});
 expect((await f.report('phase_protected',seen)).task.state).toBe('observing');
 // The grant had ended before the first read (the same run, minutes later): the same id works once it is back.
 let noGrant=true;
 const grantless=async(b:any)=>noGrant&&b.operation==='scope-status'?{success:true,grants:[]}:f.call(b);
 const again={...boundary,requestId:'phase_grantless',phase:'implementation'};
 await expect(f.host.agent(connectionId,again,grantless)).rejects.toThrow('같은 requestId로 이 boundary를 한 번 다시');
 noGrant=false;expect((await f.host.agent(connectionId,again,grantless)).task).toMatchObject({requestId:'phase_grantless',state:'observing'});
 // Once the screen was read, a later protected window is the ordinary held phase: the same id is not taken again.
 const g=fixture();let late=false;
 const lateCall=async(b:any)=>{if(b.operation==='scope-observe'&&late)throw Error('화면을 읽지 못했습니다: protected-foreground');return g.call(b);};
 const first=await g.host.agent(connectionId,{...boundary,requestId:'phase_late'},lateCall);expect(first.task.state).toBe('observing');
 late=true;await expect(g.host.agent(connectionId,{operation:'effort-observe',taskId:'phase_late'},lateCall)).rejects.toThrow('protected-foreground');
 expect((await g.send({operation:'effort-receipt',taskId:'phase_late'})).task).toMatchObject({state:'held',reason:'observation-unavailable'});
});
test('a report without a confirmed effort input cannot create a change in conversation context',async()=>{
 const f=fixture(),seen=await f.begin();
 await f.report('phase_0001',seen);
 const done=await f.report('phase_0001',seen,true,{effort:'high'});
 expect(done.conversationContext).toBeUndefined();
 expect((await f.send({operation:'effort-status'})).conversationContext).toBeUndefined();
 const g=fixture(),same=await g.begin('phase_same','implementation','구현');
 expect((await g.report('phase_same',same,true)).conversationContext).toBeUndefined();
});
test('unknown dispatch stops future changes and receipt reads do not resend',async()=>{
 const f=fixture(),seen=await f.begin();await f.report('phase_0001',seen);f.lose();await expect(f.click('phase_0001',seen,10)).rejects.toThrow('lost');
 expect((await f.send({operation:'effort-receipt',taskId:'phase_0001'})).native.receipt.state).toBe('unknown');
 // The unknown outcome blocks the connection's next phase too; only the person's off → on starts it afresh.
 await expect(f.begin('phase_0002')).rejects.toThrow('이전 변경 결과');expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(1);
 f.host.setAutomatic(false);f.host.setAutomatic(true);expect((await f.begin('phase_0002')).task.state).toBe('observing');
});
test('an action refused before dispatch holds the phase; only a possibly delivered one becomes unknown',async()=>{
 const host=new ComputerUseEffort(()=>1000000,true),calls:any[]=[];
 const call=async(body:any):Promise<any>=>{calls.push(body);
  if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'desktop'},owner:'agent'}]};
  if(body.operation==='scope-observe')return {success:true,epoch:1,observationId:'observation_'+calls.length,observation:{foreground:{bundleId},applications:[{id:'target_app',bundleId}]},image:{data:'AAAA',mediaType:'image/jpeg',width:100,height:100}};
  if(body.operation==='scope-click')throw Object.assign(Error('이 AI가 실행 중인 앱(자기 호스트)에는 컴퓨터 유즈로 입력하지 않습니다.'),{notDispatched:true});
  throw Error('unexpected '+body.operation);
 };
 const send=(body:any)=>host.agent(connectionId,body,call);
 const seen=await send({operation:'effort-boundary',requestId:'phase_refused',phase:'planning',context:'설계',...target});
 await send({operation:'effort-report',taskId:'phase_refused',observationId:seen.observationId,conversation:'테스트 대화',model:'same-model',effort:'medium',composerEmpty:true,pickerOpen:false,finish:false});
 await expect(send({operation:'effort-action',taskId:'phase_refused',action:{operation:'click',requestId:'refused_click',observationId:seen.observationId,displayId:'display_fixture',x:10,y:10,button:'left',clickCount:1,axOnly:true}})).rejects.toThrow('자기 호스트');
 const receipt=await send({operation:'effort-receipt',taskId:'phase_refused'});
 expect(receipt.task).toMatchObject({state:'held',reason:'native-refused',actions:0});expect(receipt.native).toBeUndefined();
 expect(calls.some(c=>c.operation==='scope-receipt')).toBe(false);
 // Not stopped: the next phase still starts (without naming the target again), nothing is left unresolved.
 expect(host.list()[0]!.enabled).toBe(true);
 expect((await send({operation:'effort-boundary',requestId:'phase_next',phase:'implementation',context:'구현'})).task.state).toBe('observing');
});
test('the switch is the person\'s: off refuses every connection, and no agent operation turns it on or names a grant',async()=>{
 const off=new ComputerUseEffort(()=>1000000),never=async()=>{throw Error('must not call');};
 await expect(off.agent('another_connection',{operation:'effort-boundary',requestId:'phase_0001',phase:'planning',context:'설계',...target},never)).rejects.toThrow('꺼져');
 expect((await off.agent('another_connection',{operation:'effort-status'},never)).automatic).toEqual({enabled:false});
 for(const operation of ['effort-switch','effort-configure'])await expect(off.agent('another_connection',{operation,enabled:true},never)).rejects.toThrow('지원하지');
 const f=fixture();
 // The first phase must name its target; an unknown app or a blank conversation never makes a policy.
 await expect(f.send({operation:'effort-boundary',requestId:'phase_0001',phase:'planning',context:'설계'})).rejects.toThrow('대상 앱');
 await expect(f.begin('phase_0001','planning','설계',{bundleId:'com.apple.Terminal',conversation:'x'})).rejects.toThrow('대상 앱');
 await expect(f.begin('phase_0001','planning','설계',{bundleId,conversation:' '})).rejects.toThrow('대상 앱');
 expect(f.host.list()).toEqual([]);expect(f.calls).toHaveLength(0);
 for(const operation of ['configure','switch'])expect(()=>computerUseEffortMcpRequest({operation,enabled:true})).toThrow();
 expect(()=>computerUseEffortMcpRequest({operation:'status',grant})).toThrow();
 expect(COMPUTER_USE_EFFORT_MCP_TOOL.description).toContain('each work phase');
});
test('stale screens, unobserved target, unsafe keys and changed conversation never dispatch',async()=>{
 const f=fixture(),seen=await f.begin();await expect(f.click('phase_0001',seen,10)).rejects.toThrow('먼저');f.advance(15001);
 await expect(f.report('phase_0001',seen)).rejects.toThrow('방금');const fresh=await f.send({operation:'effort-observe',taskId:'phase_0001'});await f.report('phase_0001',fresh);
 await expect(f.send({operation:'effort-action',taskId:'phase_0001',action:{operation:'key',requestId:'unsafe_enter',observationId:fresh.observationId,key:'Enter',modifiers:[]}})).rejects.toThrow();
 const changed=await f.report('phase_0001',fresh,false,{conversation:'다른 대화'});expect(changed.task).toMatchObject({state:'held',reason:'target-changed'});expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(0);
 // Another conversation on screen is not a person's choice: the next phase starts again.
 await expect(f.send({operation:'effort-observe',taskId:'phase_0001'})).rejects.toThrow('멈춰');
 expect((await f.begin('phase_0002','implementation','구현')).task.state).toBe('observing');
});
test('native refusal and an unsupported picker do not become application proofs',async()=>{
 const f=fixture(),seen=await f.begin();await expect(f.report('phase_0001',seen,true)).rejects.toThrow('선택값');
 expect((await f.send({operation:'effort-hold',taskId:'phase_0001',reason:'unsupported-picker'})).task.state).toBe('held');
});
test('a hold that names the observation it holds on is still a hold; any other extra field is refused',async()=>{
 const f=fixture(),seen=await f.begin();
 await expect(f.send({operation:'effort-hold',taskId:'phase_0001',reason:'target-changed',extra:1} as never)).rejects.toThrow('보류 사유');
 expect((await f.send({operation:'effort-hold',taskId:'phase_0001',reason:'target-changed',observationId:seen.observationId})).task).toMatchObject({state:'held',reason:'target-changed'});
});
test('duplicate phase IDs and connection retirement cannot replay; policy memory is bounded by connections',async()=>{
 const f=fixture();await f.begin();const count=f.calls.length;await f.begin();expect(f.calls).toHaveLength(count);await expect(f.begin('phase_0001','verification')).rejects.toThrow('내용');
 f.host.end(connectionId);expect(f.host.list()).toEqual([]);f.host.setAutomatic(false);await expect(f.begin()).rejects.toThrow('꺼져');
});
test('source response pixels remain one MCP image; request transport uses same connection heartbeat',async()=>{
 const f=fixture(),sent:any[]=[];const c=new ComputerUseMcpConnection(async body=>{sent.push(body);return f.send(body);});
 try{const result=await c.call(computerUseEffortMcpRequest({operation:'boundary',requestId:'phase_0001',phase:'planning',context:'설계',...target}));
 const m=computerUseMcpResult(result);expect(m.content.filter(c=>c.type==='image')).toHaveLength(1);expect(JSON.stringify(m.structuredContent)).not.toContain('AAAA');
 expect(sent[0]).toMatchObject({operation:'effort-boundary',bundleId,conversation:'테스트 대화'});}finally{await c.close().catch(()=>{});}
});
test('the runtime switch is the person\'s, kept across a restart; agents cannot turn it on',async()=>{
 const recovery=new ComputerUseRecovery(':memory:');const channel={available:false,dispose(){},request:async()=>({success:false})};
 const store=computerUseEffortSwitchMemory(false);
 const runtime=new ComputerUseRuntime(channel,recovery,{effortSwitch:store});const agent=(body:any)=>runtime.agent('1'.repeat(64),'fixture',body);
 try{const status=await agent({operation:'effort-status'});expect(status.policy).toBe(null);expect(status.automatic).toEqual({enabled:false});expect(status.guidance).toContain('꺼져');
 // Off now means the person turned it off: an AI must not ask to turn it on.
 expect(status.guidance).toContain('켜 달라고 요청하지');
 await expect(agent({operation:'effort-switch',enabled:true,expectedRevision:0})).rejects.toThrow();
 expect(((await runtime.manage({operation:'effort-status'})) as any).automatic).toEqual({enabled:false,revision:0});
 await expect(runtime.manage({operation:'effort-switch',enabled:true,expectedRevision:1})).rejects.toThrow('바뀌');
 await expect(runtime.manage({operation:'effort-switch',enabled:true,expectedRevision:0,consent:true})).rejects.toThrow('확인');
 expect(((await runtime.manage({operation:'effort-switch',enabled:true,expectedRevision:0})) as any).automatic).toEqual({enabled:true,revision:1});
 expect(store.saved()).toBe(true);expect((await agent({operation:'effort-status'})).guidance).toContain('bundleId');
 await expect(agent({operation:'effort-boundary',requestId:'phase_0001',phase:'planning',context:'設計',...target})).rejects.toThrow('승인');
 }finally{runtime.dispose();}
 // A restart keeps the person's choice; off ends every policy and is saved too.
 const again=new ComputerUseRuntime(channel,recovery,{effortSwitch:store});
 try{expect(((await again.manage({operation:'effort-status'})) as any).automatic.enabled).toBe(true);
 await again.manage({operation:'effort-switch',enabled:false,expectedRevision:0});expect(store.saved()).toBe(false);
 expect(((await again.manage({operation:'effort-status'})) as any).policies).toEqual([]);
 }finally{again.dispose();}
 // A file that cannot be written never turns it on; turning off still applies, and says the file is behind.
 const broken={read:()=>({enabled:false,unreadable:false}),write:()=>{throw Error('disk');}};
 const third=new ComputerUseRuntime(channel,recovery,{effortSwitch:broken});
 try{await expect(third.manage({operation:'effort-switch',enabled:true,expectedRevision:0})).rejects.toThrow('켜지 않았습니다');
 expect(((await third.manage({operation:'effort-status'})) as any).automatic.enabled).toBe(false);
 }finally{third.dispose();}
 const fourth=new ComputerUseRuntime(channel,recovery,{effortSwitch:{read:()=>({enabled:true,unreadable:false}),write:()=>{throw Error('disk');}}});
 try{await expect(fourth.manage({operation:'effort-switch',enabled:false,expectedRevision:0})).rejects.toThrow('다시 켜질 수');
 expect(((await fourth.manage({operation:'effort-status'})) as any).automatic.enabled).toBe(false);
 }finally{fourth.dispose();recovery.close();}
});

test('a focused target preserves Max and a newly named conversation starts a fresh report baseline',async()=>{
 const f=fixture();let seen=await f.begin();await f.report('phase_0001',seen,false,{effort:'medium'});await f.click('phase_0001',seen,20);seen=await f.send({operation:'effort-observe',taskId:'phase_0001'});await f.report('phase_0001',seen,true);
 seen=await f.begin('phase_0002','planning','설계',{bundleId,conversation:'새 대화'});expect(f.host.list()[0]).toMatchObject({conversation:'새 대화',revision:2});const done=await f.report('phase_0002',seen,true,{conversation:'새 대화',model:'new-model'});expect(done.task.state).toBe('screen-observed');
 const g=fixture();let target=await g.begin();await g.send({operation:'effort-action',taskId:'phase_0001',action:{operation:'focus-app',applicationId:'target_app',observationId:target.observationId,requestId:'focus_fixture'}});
 target=await g.send({operation:'effort-observe',taskId:'phase_0001'});expect((await g.report('phase_0001',target,false,{effort:'Max'})).task.reason).toBe('preserved-current');
});

test('an unrecognized visible effort never authorizes a click',async()=>{
 const f=fixture(),seen=await f.begin();
 const result=await f.send({operation:'effort-action',taskId:'phase_0001',screen:{conversation:'테스트 대화',model:'same-model',effort:'터보',composerEmpty:true,pickerOpen:false},action:{operation:'click',requestId:'unknown_effort_click',observationId:seen.observationId,displayId:'display_fixture',x:10,y:10,button:'left',clickCount:1}});
 expect(result.task.state).toBe('held');expect(result.task.reason).toBe('unsupported-picker');expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(0);
});

test('concurrent action preflights serialize before native dispatch',async()=>{
 const f=fixture(),seen=await f.begin();await f.report('phase_0001',seen);
 const first=f.click('phase_0001',seen,10);await expect(f.click('phase_0001',seen,20)).rejects.toThrow('진행 중');await first;
 expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(1);
});

test('revocation during a native status await releases no screenshot or input',async()=>{
 const host=new ComputerUseEffort(Date.now,true);let release!:(value:any)=>void;const calls:any[]=[];
 const pending=host.agent(connectionId,{operation:'effort-boundary',requestId:'phase_revoke',phase:'planning',context:'설계',...target},async body=>{calls.push(body);return new Promise(resolve=>{release=resolve;});});
 host.setAutomatic(false);release({success:true,grants:[{grant,epoch:1,owner:'agent',scope:{kind:'desktop'}}]});
 await expect(pending).rejects.toThrow('허용이 끝났습니다');expect(calls).toHaveLength(1);expect(host.list()).toEqual([]);
});

test('a fresh screenshot report and action can share one tool call within the native observation window',async()=>{
 const f=fixture(),seen=await f.begin();
 const result=await f.send({operation:'effort-action',taskId:'phase_0001',screen:{conversation:'테스트 대화',model:'same-model',effort:'medium',composerEmpty:true,pickerOpen:false},action:{operation:'click',requestId:'inline_report_click',observationId:seen.observationId,displayId:'display_fixture',x:10,y:10,button:'left',clickCount:1}});
 expect(result.task.state).toBe('changing');expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(1);
});

test('transient native reads retry with a fresh grant check and never replay a preceding input',async()=>{
 const f=fixture(),seen=await f.begin();await f.report('phase_0001',seen);await f.click('phase_0001',seen,20);
 let reads=0;const calls:any[]=[];
 const fresh=await f.host.agent(connectionId,{operation:'effort-observe',taskId:'phase_0001'},async body=>{
  if(body.elements)return {success:true,observation:{elements:[]}};calls.push(body);if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'desktop'},owner:'agent'}]};
  if(++reads<3)throw Error('화면을 읽지 못했습니다: target-changed');
  return {...seen,observationId:'fresh_after_transition'};
 });
 expect(calls.map(c=>c.operation)).toEqual(['scope-status','scope-observe','scope-status','scope-observe','scope-status','scope-observe']);
 expect(fresh.observationId).toBe('fresh_after_transition');expect(fresh.task.actions).toBe(1);
 expect((await f.report('phase_0001',fresh,true)).task.state).toBe('screen-observed');
 expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(1);
});

test('exhausted reads preserve unknown outcome and the original receipt without input replay',async()=>{
 const f=fixture(),seen=await f.begin();await f.report('phase_0001',seen);await f.click('phase_0001',seen,20);let reads=0;
 await expect(f.host.agent(connectionId,{operation:'effort-observe',taskId:'phase_0001'},async body=>{
  if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'desktop'},owner:'agent'}]};
  if(body.elements)return {success:true,observation:{elements:[]}};reads++;throw Error('observation-discarded');
 })).rejects.toThrow('observation-discarded');
 expect(reads).toBe(3);expect((await f.send({operation:'effort-receipt',taskId:'phase_0001'})).task.state).toBe('unknown');
 await expect(f.begin('another_phase')).rejects.toThrow('이전 변경 결과');expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(1);
});

test('permission, takeover and unknown failures are not transient reads',async()=>{
 for(const reason of ['permission-or-secure-input','person-has-control','lost response']){
  const f=fixture();let reads=0;
  await expect(f.host.agent(connectionId,{operation:'effort-boundary',requestId:'phase_guard',phase:'planning',context:'설계',...target},async body=>{
   if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'desktop'},owner:'agent'}]};
   if(body.elements)return {success:true,observation:{elements:[]}};reads++;throw Error(reason);
  })).rejects.toThrow(reason);expect(reads).toBe(1);
 }
});

test('revocation between transient reads prevents the next capture',async()=>{
 const f=fixture();let statuses=0,reads=0;
 await expect(f.host.agent(connectionId,{operation:'effort-boundary',requestId:'phase_revoke_retry',phase:'planning',context:'설계',...target},async body=>{
  if(body.operation==='scope-status'){if(++statuses===2)f.host.setAutomatic(false);return {success:true,grants:[{grant,epoch:1,scope:{kind:'desktop'},owner:'agent'}]};}
  if(body.elements)return {success:true,observation:{elements:[]}};reads++;throw Error('stale-observation');
 })).rejects.toThrow('허용이 끝났습니다');expect(statuses).toBe(2);expect(reads).toBe(1);
});

test('a person\'s own model or effort change stops that conversation, for every connection, until the switch restarts it',async()=>{
 const f=fixture();let seen=await f.begin();await f.report('phase_0001',seen);await f.click('phase_0001',seen,10);
 seen=await f.send({operation:'effort-observe',taskId:'phase_0001'});await f.report('phase_0001',seen);await f.click('phase_0001',seen,20);
 seen=await f.send({operation:'effort-observe',taskId:'phase_0001'});expect((await f.report('phase_0001',seen,true)).task.state).toBe('screen-observed');
 // The person set it to low by hand after the AI set high.
 seen=await f.begin('phase_0002','implementation','구현');
 const held=await f.report('phase_0002',seen,false,{effort:'low'});expect(held.task).toMatchObject({state:'held',reason:'manual-change'});
 expect(f.host.list()[0]).toMatchObject({enabled:false,stopReason:'manual-change'});
 await expect(f.begin('phase_0003','verification','검증')).rejects.toThrow('직접 바꾼');
 // Another AI connection naming the same conversation is stopped too (it used to treat the person's value as a baseline).
 const other=(body:any)=>f.host.agent('controller_2',body,async()=>{throw Error('must not observe');});
 await expect(other({operation:'effort-boundary',requestId:'phase_other',phase:'planning',context:'설계',...target})).rejects.toThrow('직접 바꾼');
 // The stop outlives the connection that saw it, and the panel can still show it.
 f.host.end(connectionId);await expect(f.begin('phase_0003','verification','검증')).rejects.toThrow('직접 바꾼');
 expect(f.host.stoppedTargets()).toMatchObject([{bundleId,conversation:'테스트 대화',reason:'manual-change'}]);
 const clicks=f.calls.filter(c=>c.operation==='scope-click').length;
 f.host.setAutomatic(false);f.host.setAutomatic(true);expect(f.host.stoppedTargets()).toEqual([]);
 expect((await f.begin('phase_0003','verification','검증')).task.state).toBe('observing');expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(clicks);
});

test('an abandoned observation sent nothing: a newer phase replaces it at once (it used to block for 10 minutes)',async()=>{
 const f=fixture();const first=await f.begin();
 expect((await f.begin('phase_0002','implementation','구현')).task.state).toBe('observing');
 expect((await f.send({operation:'effort-receipt',taskId:'phase_0001'})).task).toMatchObject({state:'held',reason:'superseded',actions:0});
 // The replaced phase is over: its screenshot can no longer authorize anything.
 await expect(f.report('phase_0001',first)).rejects.toThrow('종료');
 f.advance(600001);
 expect((await f.begin('phase_0003','verification','검증')).task.state).toBe('observing');
 expect((await f.send({operation:'effort-receipt',taskId:'phase_0002'})).task).toMatchObject({state:'held',reason:'expired',actions:0});
 expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(0);
});

test('a long session keeps working past 64 phases: finished phases are pruned, an old requestId is never a new phase',async()=>{
 const f=fixture();
 for(let i=0;i<80;i++){const id='phase_long_'+String(i).padStart(4,'0'),seen=await f.begin(id,'verification','검증');await f.report(id,seen);await f.send({operation:'effort-hold',taskId:id,reason:'input-in-use'});}
 expect((await f.begin('phase_long_last','handoff','인계')).task.state).toBe('observing');
 // The first phases were dropped: reading one says so, and resending one never starts a new observation.
 expect((await f.send({operation:'effort-receipt',taskId:'phase_long_last'})).task.state).toBe('observing');
 await expect(f.send({operation:'effort-receipt',taskId:'phase_long_0000'})).rejects.toThrow('정리');
 const observes=f.calls.filter(c=>c.operation==='scope-observe').length;
 await expect(f.begin('phase_long_0000','verification','검증')).rejects.toThrow('이미 끝난');
 await expect(f.begin('phase_long_0001','planning','다른 내용')).rejects.toThrow('내용이 다릅니다');
 expect(f.calls.filter(c=>c.operation==='scope-observe')).toHaveLength(observes);
});

test('reading the original receipt settles an unknown input once Control shows its result; nothing is replayed',async()=>{
 const f=fixture(),seen=await f.begin();await f.report('phase_0001',seen);f.lose();await expect(f.click('phase_0001',seen,10)).rejects.toThrow('lost');
 await expect(f.begin('phase_0002')).rejects.toThrow('이전 변경 결과');
 // Control has no result yet: still blocked.
 expect((await f.send({operation:'effort-receipt',taskId:'phase_0001'})).task.state).toBe('unknown');
 await expect(f.begin('phase_0002')).rejects.toThrow('이전 변경 결과');
 // Control now answers that the click went out: the phase is held and the next one observes afresh.
 const before=f.host.list()[0]!.revision;
 const settled=await f.host.agent(connectionId,{operation:'effort-receipt',taskId:'phase_0001'},async body=>body.operation==='scope-receipt'?{success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}}:{success:false});
 expect(settled.task).toMatchObject({state:'held',reason:'result-read'});
 expect((await f.begin('phase_0002','implementation','구현')).task.state).toBe('observing');
 // A new revision: the value that click may have set is not compared as a person's change.
 expect(f.host.list()[0]).toMatchObject({enabled:true,revision:before+1});
 expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(1);
});

test('an input whose phase expired before the screen was checked counts as stopped until its receipt is read',async()=>{
 const f=fixture(),seen=await f.begin();await f.report('phase_0001',seen);await f.click('phase_0001',seen,10);
 expect(f.host.list()[0]!.last).toMatchObject({state:'changing'});expect(f.host.list()[0]!.last).not.toHaveProperty('expired');
 // Within its time the next phase says how this one ends (observe + report finish=true, or hold) — not 「read the
 // receipt」, which does not end it and made an AI poll for up to 10 minutes.
 await expect(f.begin('phase_0002')).rejects.toThrow('아직 진행 중');
 await expect(f.begin('phase_0002')).rejects.toThrow('effort-observe 뒤 report(finish=true)');
 // Within its time a receipt read leaves it to the AI that is checking it, and says so.
 const read=await f.host.agent(connectionId,{operation:'effort-receipt',taskId:'phase_0001'},async body=>({success:true,receipt:{state:'confirmed',requestId:body.requestId}}));
 expect(read.guidance).toContain('영수증을 다시 읽지 말고');
 expect(f.host.list()[0]!.last).toMatchObject({state:'changing'});
 f.advance(600001);expect(f.host.list()[0]!.last).toMatchObject({state:'changing',expired:true});
 await expect(f.send({operation:'effort-observe',taskId:'phase_0001'})).rejects.toThrow('만료');
 await expect(f.begin('phase_0002')).rejects.toThrow('이전 변경 결과');
 await f.host.agent(connectionId,{operation:'effort-receipt',taskId:'phase_0001'},async body=>({success:true,receipt:{state:'confirmed',requestId:body.requestId}}));
 expect((await f.begin('phase_0002','implementation','구현')).task.state).toBe('observing');
});

test('a person\'s change seen after an input went out stays with the conversation; reading the receipt does not hand it back',async()=>{
 const f=fixture();const seen=await f.begin();await f.report('phase_0001',seen);await f.click('phase_0001',seen,10);
 // The input's outcome still needs its receipt, but the person's change is recorded for the conversation at once.
 expect((await f.send({operation:'effort-hold',taskId:'phase_0001',reason:'manual-change'})).task).toMatchObject({state:'unknown',reason:'manual-change'});
 expect(f.host.stoppedTargets()).toMatchObject([{bundleId,conversation:'테스트 대화',reason:'manual-change'}]);
 expect(f.host.list()[0]).toMatchObject({enabled:false,stopReason:'manual-change'});
 const settled=await f.host.agent(connectionId,{operation:'effort-receipt',taskId:'phase_0001'},async body=>({success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}}));
 expect(settled.task).toMatchObject({state:'held',reason:'manual-change'});
 await expect(f.begin('phase_0002','implementation','구현')).rejects.toThrow('직접 바꾼');
 expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(1);
});

test('after a receipt settles an unknown input, another model, or an effort neither before nor requested, is still a person\'s change',async()=>{
 const blocked=async(state:string)=>{
  const f=fixture();const seen=await f.begin();await f.report('phase_0001',seen); // medium on screen; high requested
  f.lose();await expect(f.click('phase_0001',seen,10)).rejects.toThrow('lost');
  await f.host.agent(connectionId,{operation:'effort-receipt',taskId:'phase_0001'},async body=>({success:true,receipt:{state,requestId:body.requestId}}));
  return f;
 };
 // While it was blocked the person switched the model: the AI never changes the model, so that stops the conversation.
 let f=await blocked('refused');let seen=await f.begin('phase_0002','implementation','구현');
 expect((await f.report('phase_0002',seen,false,{model:'other-model'})).task).toMatchObject({state:'held',reason:'manual-change'});
 await expect(f.begin('phase_0003','verification','검증')).rejects.toThrow('직접 바꾼');
 // The person set low by hand: neither the value before the input (medium) nor the requested one (high).
 f=await blocked('dispatched-unverified');seen=await f.begin('phase_0002','handoff','완료 보고');
 expect((await f.report('phase_0002',seen,false,{effort:'low'})).task).toMatchObject({state:'held',reason:'manual-change'});
 // The value the input itself may have set is not a person's change, and the phase goes on.
 for(const effort of ['high','medium']){
  f=await blocked('dispatched-unverified');seen=await f.begin('phase_0002','handoff','완료 보고');
  expect((await f.report('phase_0002',seen,false,{effort})).task.state).toBe('observing');
 }
 expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(1);
});

test('a conversation the person changed by hand stays stopped after an app restart; an unreadable record stops every conversation until off → on',async()=>{
 const store=computerUseEffortStopsMemory(),f=fixture(store);const seen=await f.begin();await f.report('phase_0001',seen);
 await f.send({operation:'effort-hold',taskId:'phase_0001',reason:'manual-change'});
 expect(store.saved()).toMatchObject([{bundleId,conversation:'테스트 대화'}]);expect(f.host.stopsState()).toBe('ok');
 // A new sidecar (an update) reads the record: that conversation is still the person's.
 const restarted=fixture(store);await expect(restarted.begin()).rejects.toThrow('직접 바꾼');
 expect(restarted.host.stoppedTargets()).toMatchObject([{bundleId,conversation:'테스트 대화',reason:'manual-change'}]);
 expect((await restarted.begin('phase_0002','planning','설계',{bundleId,conversation:'다른 대화'})).task.state).toBe('observing');
 restarted.host.setAutomatic(false);expect(store.saved()).toEqual([]);restarted.host.setAutomatic(true);
 expect((await restarted.begin('phase_0003')).task.state).toBe('observing');
 // A record that cannot be read: no conversation is changed, and the panel is told, until the person's off → on.
 const bad=fixture({read:()=>({stops:[],unreadable:true}),write:()=>{}});expect(bad.host.stopsState()).toBe('unreadable');
 await expect(bad.begin()).rejects.toThrow('기록을 읽지 못해');expect(bad.calls).toHaveLength(0);
 bad.host.setAutomatic(false);bad.host.setAutomatic(true);expect(bad.host.stopsState()).toBe('ok');expect((await bad.begin()).task.state).toBe('observing');
 const throwing=fixture({read:()=>{throw Error('disk');},write:()=>{}});expect(throwing.host.stopsState()).toBe('unreadable');
 // A record that cannot be saved still stops the conversation now, and says a restart may lift it.
 const unsaved=fixture({read:()=>({stops:[],unreadable:false}),write:()=>{throw Error('disk');}});const shot=await unsaved.begin();await unsaved.report('phase_0001',shot);
 await unsaved.send({operation:'effort-hold',taskId:'phase_0001',reason:'manual-change'});expect(unsaved.host.stopsState()).toBe('unsaved');
 await expect(unsaved.begin('phase_0002')).rejects.toThrow('직접 바꾼');
});

test('on by default: no file (or no store) is on, a saved off stays off, an unreadable file is off and says so; readiness names what is missing',async()=>{
 const recovery=new ComputerUseRecovery(':memory:');const channel={available:false,dispose(){},request:async()=>({success:false})};
 const status=async(r:ComputerUseRuntime)=>(await r.manage({operation:'effort-status'})) as any;
 const fresh=new ComputerUseRuntime(channel,recovery,{effortSwitch:{read:()=>({enabled:true,unreadable:false,missing:true}),write:()=>{}}});
 try{const s=await status(fresh);expect(s.automatic).toEqual({enabled:true,revision:0});expect(s.setting).toEqual({source:'default',stops:'ok'});
  // Being on is not working: this fixture has no Control link and Computer Use is off, and the panel is told so.
  // 2026-12-12 (slice 1): it also says whether only reopening the app helps (a link that was never there: no), what blocks it
  // first and whether the helper pool could take a job.
  expect(s.readiness).toEqual({platform:process.platform==='darwin'?'supported':'unsupported',control:'unavailable',restartRequired:false,access:'off',grantedConnections:0,
   blocked:process.platform==='darwin'?'control-unavailable':'unsupported',helper:'ready'});
  expect(s.stoppedTargets).toEqual([]);
  // The person turns it off: saved, and the source says it was their choice.
  const off=await fresh.manage({operation:'effort-switch',enabled:false,expectedRevision:0}) as any;expect(off.automatic).toEqual({enabled:false,revision:1});
  expect((await status(fresh)).setting).toEqual({source:'saved',stops:'ok'});
 }finally{fresh.dispose();}
 const none=new ComputerUseRuntime(channel,recovery,{});
 try{expect((await status(none)).automatic.enabled).toBe(true);expect((await status(none)).setting).toEqual({source:'memory',stops:'ok'});}finally{none.dispose();}
 const saved=new ComputerUseRuntime(channel,recovery,{effortSwitch:computerUseEffortSwitchMemory(false)});
 try{expect((await status(saved)).automatic.enabled).toBe(false);expect((await status(saved)).setting).toEqual({source:'saved',stops:'ok'});}finally{saved.dispose();}
 for(const read of [()=>({enabled:false,unreadable:true}),()=>{throw Error('disk');}]){
  const bad=new ComputerUseRuntime(channel,recovery,{effortSwitch:{read:read as any,write:()=>{}}});
  try{expect((await status(bad)).automatic.enabled).toBe(false);expect((await status(bad)).setting).toEqual({source:'unreadable',stops:'ok'});
   await bad.manage({operation:'effort-switch',enabled:true,expectedRevision:0});expect((await status(bad)).setting).toEqual({source:'saved',stops:'ok'});}finally{bad.dispose();}
 }
 const windows=new ComputerUseRuntime(channel,recovery,{platform:'win32'});
 try{expect((await status(windows)).readiness.platform).toBe('unsupported');}finally{windows.dispose();recovery.close();}
});

test('the runtime reads the stop record at start and reports its state to the panel',async()=>{
 const recovery=new ComputerUseRecovery(':memory:');const channel={available:false,dispose(){},request:async()=>({success:false})};
 const kept=computerUseEffortStopsMemory([{bundleId,conversation:'테스트 대화',at:1}]);
 const runtime=new ComputerUseRuntime(channel,recovery,{effortStops:kept});
 try{const s=await runtime.manage({operation:'effort-status'}) as any;
  expect(s.setting).toEqual({source:'memory',stops:'ok'});expect(s.stoppedTargets).toMatchObject([{bundleId,conversation:'테스트 대화',reason:'manual-change'}]);
  // The person's off → on clears the record on disk as well.
  await runtime.manage({operation:'effort-switch',enabled:false,expectedRevision:0});expect(kept.saved()).toEqual([]);
 }finally{runtime.dispose();}
 // Review E-4: the scope fence's stops come back from their own record, as scope-changed, and off → on clears it too.
 const fenced=computerUseEffortStopsMemory([{bundleId,conversation:'울타리 대화',at:2}]);
 const restarted=new ComputerUseRuntime(channel,recovery,{effortScopeStops:fenced});
 try{const s=await restarted.manage({operation:'effort-status'}) as any;
  expect(s.stoppedTargets).toMatchObject([{bundleId,conversation:'울타리 대화',reason:'scope-changed'}]);
  await restarted.manage({operation:'effort-switch',enabled:false,expectedRevision:0});expect(fenced.saved()).toEqual([]);
 }finally{restarted.dispose();}
 // 2026-12-14 (v4415 real run): the own-picks store was wired before the runtime's clock, and the constructor threw —
 // every computer-use call on the installed app failed with 'this.now is not a function'.
 const picks=computerUseEffortOwnPicksMemory([{bundleId,conversation:'고른 대화',modelId:'m',model:'M',at:Date.now()}]);
 const withPicks=new ComputerUseRuntime(channel,recovery,{effortOwnPicks:picks});
 try{expect(((await withPicks.manage({operation:'effort-status'})) as any).setting).toEqual({source:'memory',stops:'ok'});}finally{withPicks.dispose();}
 const unreadable=new ComputerUseRuntime(channel,recovery,{effortStops:{read:()=>({stops:[],unreadable:true}),write:()=>{}}});
 try{expect(((await unreadable.manage({operation:'effort-status'})) as any).setting).toEqual({source:'memory',stops:'unreadable'});}finally{unreadable.dispose();}
 const scopeUnreadable=new ComputerUseRuntime(channel,recovery,{effortScopeStops:{read:()=>({stops:[],unreadable:true}),write:()=>{}}});
 try{expect(((await scopeUnreadable.manage({operation:'effort-status'})) as any).setting).toEqual({source:'memory',stops:'unreadable'});}finally{scopeUnreadable.dispose();recovery.close();}
});

function codexPickerFixture(automatic=false,labels={sol:'Sol',astra:'Astra',screenSol:'Sol',screenAstra:'Astra'},popups?:any[],ownPicks?:ComputerUseEffortOwnPicksStore){
  const codex='com.openai.codex',conversation='명시적으로 허용한 Codex 대화';
  const selection={model:labels.astra,modelId:'gpt-6.2-astra',effort:'high'} as const;
  const before={turnId:'first',model:'gpt-6.2-sol',effort:'medium',observedAt:1000000};
  let applied=false, seq=0, pickerOpen=false, model=labels.screenSol, effort='medium', now=1000000;
  const make=()=>{const made=new ComputerUseEffort(()=>++now,true,undefined,async(name,selected)=>{
    expect(name).toBe(conversation);
    expect(selected).toEqual(automatic?{effort:'high'}:selection);
    return {starting:before,
      modelPair:tier=>tier==='high'?{current:{model:labels.sol,modelId:before.model},selected:{model:selection.model,modelId:selection.modelId}}:null,
      mark:(automaticSelection)=>{
        expect(automaticSelection).toEqual(automatic?selection:undefined);
        return ()=>applied?{state:'observed',source:'codex-turn-context',matches:true,previous:before,
      next:{turnId:'next',model:selection.modelId,effort:selection.effort,observedAt:now}}:{state:'awaiting-next-request'};
      }};
  });if(ownPicks)made.setOwnPicksStore(ownPicks);return made;};
  let host=make();
  const calls:any[]=[];
  const call=async(body:any):Promise<any>=>{
    calls.push(body);
    if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'application',application:{bundleId:codex}},owner:'agent'}]};
    if(body.operation==='scope-observe'&&body.elements){
      const shown=(popups??[]).map(e=>e.name==='$picker'?{...e,name:`${model}   ${effort[0]!.toUpperCase()+effort.slice(1)}`}:e);
      // Like the native reading: at most 250 lines unless narrowed by find.
      const read=typeof body.find==='string'?shown.filter(e=>String(e.name).toLowerCase().includes(body.find.toLowerCase())):shown.slice(0,250);
      return {success:true,observationId:'elements_'+(++seq),observation:{foreground:{bundleId:codex},elements:read}};
    }
    if(body.operation==='scope-observe')return {success:true,observationId:'explicit_'+(++seq),observation:{foreground:{bundleId:codex}},image:{data:'AAAA'}};
    if(body.operation==='scope-click'){
      if(body.x===10)pickerOpen=true;
      else if(body.x===20){model=labels.screenAstra;effort='low';pickerOpen=false;}
      else if(body.x===25){effort='high';pickerOpen=false;}
      else if(body.x===30){model=labels.screenAstra;effort='high';pickerOpen=false;}
      return {success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}};
    }
    if(body.operation==='scope-key'){
      const levels=['low','medium','high','xhigh'];const at=levels.indexOf(effort);
      if(pickerOpen&&body.key==='ArrowRight'&&at<levels.length-1)effort=levels[at+1]!;
      if(pickerOpen&&body.key==='ArrowLeft'&&at>0)effort=levels[at-1]!;
      if(body.key==='Escape')pickerOpen=false;
      return {success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}};
    }
    if(body.operation==='scope-act'){
      const item=(popups??[]).find(e=>e.ref===body.ref);
      if(item?.role==='menuitem'&&body.action==='press'){model=item.name;pickerOpen=false;}
      return {success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}};
    }
    throw Error('Unexpected native input');
  };
  const send=(input:any,id='source')=>host.agent(id,input,call);
  const boundary=(requestId='explicit_first',extra={})=>({operation:'effort-boundary',requestId,phase:'planning',context:'선택기 검증',bundleId:codex,conversation,...(automatic?{automaticModel:true}:{selection}),...extra});
  const report=(seen:any,finish=false,extra={},id='source')=>send({operation:'effort-report',taskId:seen.task.requestId,observationId:seen.observationId,
    conversation,model,effort,composerEmpty:true,pickerOpen,finish,...extra},id);
  const click=(seen:any,x:number,selectionAction?:string,option?:object,id='source')=>send({
    operation:'effort-action',taskId:seen.task.requestId,...(selectionAction?{selectionAction}:{}),...(option?{option}:{}),
    action:{operation:'click',requestId:'explicit_action_'+seq,observationId:seen.observationId,displayId:'display_fixture',x,y:10,button:'left',clickCount:1},
  },id);
  const observe=(seen:any,id='source')=>send({operation:'effort-observe',taskId:seen.task.requestId},id);
  return {get host(){return host;},calls,selection,boundary,send,report,click,observe,call,apply:()=>{applied=true;},
    /** The sidecar exits and starts again (an app update): a new host, the same screen and the same own-picks store. */
    restart:()=>{host=make();},advance:(ms:number)=>{now+=ms;}};
}

test('an inline screen report that selects a model pair returns it before picker input',async()=>{
 const f=codexPickerFixture(true);
 const seen=await f.send(f.boundary());
 const reported=await f.send({operation:'effort-action',taskId:seen.task.requestId,
   screen:{conversation:f.boundary().conversation,model:'Sol',effort:'medium',composerEmpty:true,pickerOpen:false},
   action:{operation:'click',requestId:'automatic_01',observationId:seen.observationId,displayId:'display_fixture',x:10,y:10,button:'left',clickCount:1}});
 expect(reported).toMatchObject({success:true,inputDispatched:false,task:{state:'observing',actions:0,selection:f.selection}});
 expect(reported.guidance).toContain('selectionAction');
 expect(f.calls.some(c=>c.operation==='scope-click')).toBe(false);
 const next=await f.observe(seen);
 await f.report(next);
 expect((await f.click(next,10,'open-picker')).receipt.state).toBe('dispatched-unverified');
 expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(1);
});

test('explicit Codex model and effort report starting, selected and next-turn observations',async()=>{
  const f=codexPickerFixture();
  let seen=await f.send(f.boundary());
  expect((await f.report(seen)).task.conversationStart).toMatchObject({model:'Sol',effort:'medium',runtime:{model:'gpt-6.2-sol'}});
  await f.click(seen,10,'open-picker');
  seen=await f.observe(seen);await f.report(seen);
  await expect(f.click(seen,30,'select-pair',{model:'Reserve',effort:'high'})).rejects.toThrow('일치');
  await f.click(seen,30,'select-pair',{model:'Astra',effort:'High'});
  seen=await f.observe(seen);
  const done=await f.report(seen,true);
  expect(done.conversationContext).toMatchObject({previousModel:'Sol',model:'Astra',previousEffort:'medium',effort:'high',
    appliesFrom:'next-request',verification:'agent-screen-observation',runtime:{state:'awaiting-next-request'}});
  f.apply();
  const status=await f.send({operation:'effort-status'});
  expect(status.conversationContext).toMatchObject({id:seen.task.requestId,
    runtime:{state:'observed',source:'codex-turn-context',next:{model:'gpt-6.2-astra',effort:'high'},matches:true}});
  expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(2);
  expect(f.calls.some(c=>/type-text|request-access|send/.test(c.operation))).toBe(false);
});

test('the Codex picker spells the catalog model with a space: the automatic pair still goes on, a misread version holds',async()=>{
  // 2026-12-13 19:35 (v4343 real run): Codex's catalog names 「GPT-6.2-Sol」, its picker shows 「GPT-6.2 Sol High」, and the
  // helper read the downscaled capture as 「GPT-5.2 Sol」. The exact-text comparison held the raise as configuration-changed.
  const labels={sol:'GPT-6.2-Sol',astra:'GPT-6.2-Astra',screenSol:'GPT-6.2 Sol',screenAstra:'GPT-6.2 Astra'};
  const popups=[{role:'popup',name:'$picker',ref:'e1'},{role:'button',name:'Send',ref:'e2'},{role:'popup',name:'Full access'}];
  const f=codexPickerFixture(true,labels,popups);
  let seen=await f.send(f.boundary());
  expect(seen.accessibleLabels).toEqual(['GPT-6.2 Sol Medium','Full access']);expect(seen.guidance).toContain('accessibleLabels');
  expect((await f.report(seen)).task.selection).toEqual(f.selection);
  await f.click(seen,10,'open-picker');
  seen=await f.observe(seen);await f.report(seen);
  await f.click(seen,30,'select-pair',{model:'GPT-6.2 Astra',effort:'High'});
  seen=await f.observe(seen);
  expect((await f.report(seen,true)).conversationContext).toMatchObject({previousModel:'GPT-6.2 Sol',model:'GPT-6.2 Astra',effort:'high'});

  const misread=codexPickerFixture(true,labels);
  const first=await misread.send(misread.boundary());expect(first.accessibleLabels).toBeUndefined();
  expect((await misread.report(first,false,{model:'GPT-5.2 Sol'})).task).toMatchObject({state:'held',reason:'configuration-changed'});
});

test('the Codex model picker label is offered first even behind many sidebar pop-ups, and a report that contradicts it is refused',async()=>{
  // 2026-12-13 22:41 (v4357 real run): nine 「Project actions for …」 pop-ups came before the composer's picker, so the eight
  // labels never held it; the helper read 「GPT-6.2 Astra」 as 「GPT-5.2 Astra」, and that misread became the recorded model,
  // so the next correct report was taken as a person's change and stopped the conversation.
  const labels={sol:'GPT-6.2-Sol',astra:'GPT-6.2-Astra',screenSol:'GPT-6.2 Sol',screenAstra:'GPT-6.2 Astra'};
  const sidebar=Array.from({length:9},(_,i)=>({role:'popup',name:`Project actions for P${i}`}));
  const f=codexPickerFixture(true,labels,[...sidebar,{role:'popup',name:'$picker'}]);
  const seen=await f.send(f.boundary());
  expect(seen.accessibleLabels).toHaveLength(8);expect(seen.accessibleLabels[0]).toBe('GPT-6.2 Sol Medium');
  await expect(f.report(seen,false,{model:'GPT-5.2 Sol'})).rejects.toThrow('accessibleLabels');
  await expect(f.report(seen,false,{effort:'high'})).rejects.toThrow('GPT-6.2 Sol Medium');
  expect((await f.report(seen)).task.selection).toEqual(f.selection);

  // v4359: 250 sidebar lines and more came before the picker; only a reading narrowed by an effort word reached it.
  const long=codexPickerFixture(true,labels,[...Array.from({length:260},(_,i)=>({role:'popup',name:`Project actions for Q${i}`})),{role:'popup',name:'$picker'}]);
  const far=await long.send(long.boundary());
  expect(far.accessibleLabels[0]).toBe('GPT-6.2 Sol Medium');
  expect(long.calls.filter(c=>c.operation==='scope-observe'&&c.find==='Medium')).toHaveLength(1);
  await expect(long.report(far,false,{model:'GPT-5.2 Sol'})).rejects.toThrow('accessibleLabels');

  // 2026-12-14 03:42 (v4375 real run): Codex writes low as 「Light」. Behind the sidebar the 「GPT-6.2 Sol Light」 label was
  // never found, because neither the narrowed reading nor the label pattern knew that word, so the effort came from the image.
  const light=codexPickerFixture(true,labels,[...Array.from({length:260},(_,i)=>({role:'popup',name:`Project actions for L${i}`})),{role:'popup',name:'GPT-6.2 Sol Light'}]);
  const lit=await light.send(light.boundary());
  expect(lit.accessibleLabels[0]).toBe('GPT-6.2 Sol Light');
  await expect(light.report(lit,false,{effort:'medium'})).rejects.toThrow('GPT-6.2 Sol Light');
});

test('a Codex model pick presses the open menu item named as the requested model, not the clicked point',async()=>{
  // 2026-12-13 23:05 (v4359 real run): clicks on 「GPT-6.2 Sol」 in Codex's model submenu closed it with no change;
  // an Accessibility press on that menu item switched the model.
  const labels={sol:'GPT-6.2-Sol',astra:'GPT-6.2-Astra',screenSol:'GPT-6.2 Sol',screenAstra:'GPT-6.2 Astra'};
  const f=codexPickerFixture(true,labels,[{role:'popup',name:'$picker',ref:'e1'},{role:'menuitem',name:'GPT-6.2 Sol',ref:'e2',value:'1'},
    {role:'menuitem',name:'GPT-6.2 Astra',ref:'e3',value:'0'},{role:'menuitem',name:'GPT-6.3 Astra',ref:'e4',value:'0'}]);
  let seen=await f.send(f.boundary());
  expect((await f.report(seen)).task.selection).toEqual(f.selection);
  await f.click(seen,10,'open-picker');
  seen=await f.observe(seen);await f.report(seen);
  const picked=await f.click(seen,99,'select-model',{model:'GPT-6.2 Astra'});
  expect(picked.receipt.state).toBe('dispatched-unverified');
  expect(f.calls.filter(c=>c.operation==='scope-act')).toEqual([expect.objectContaining({ref:'e3',action:'press'})]);
  expect(f.calls.some(c=>c.operation==='scope-click'&&c.x===99)).toBe(false);
  seen=await f.observe(seen);
  expect((await f.report(seen)).task.report).toMatchObject({model:'GPT-6.2 Astra',pickerOpen:false});

  // No single matching item: the observed click goes as before.
  const plainClick=codexPickerFixture(true,labels,[{role:'popup',name:'$picker',ref:'e1'}]);
  let other=await plainClick.send(plainClick.boundary());await plainClick.report(other);
  await plainClick.click(other,10,'open-picker');other=await plainClick.observe(other);await plainClick.report(other);
  await plainClick.click(other,20,'select-model',{model:'GPT-6.2 Astra'});
  expect(plainClick.calls.some(c=>c.operation==='scope-act')).toBe(false);
  expect(plainClick.calls.some(c=>c.operation==='scope-click'&&c.x===20)).toBe(true);
});

test('after a Codex model pick, the effort slider moves by one arrow key toward the requested level',async()=>{
  // 2026-12-13 23:22 (v4363 real run): after the Sol pick the picker showed the effort slider; a click on its Low dot did
  // nothing, and select-effort refused keys, so the requested pair could not be finished.
  const labels={sol:'GPT-6.2-Sol',astra:'GPT-6.2-Astra',screenSol:'GPT-6.2 Sol',screenAstra:'GPT-6.2 Astra'};
  const f=codexPickerFixture(true,labels,[{role:'popup',name:'$picker',ref:'e1'},{role:'menuitem',name:'GPT-6.2 Astra',ref:'e3',value:'0'}]);
  let seen=await f.send(f.boundary());await f.report(seen);
  await f.click(seen,10,'open-picker');seen=await f.observe(seen);await f.report(seen);
  await f.click(seen,99,'select-model',{model:'GPT-6.2 Astra'});
  seen=await f.observe(seen);await f.report(seen);
  await f.click(seen,10,'open-picker');seen=await f.observe(seen);
  expect((await f.report(seen)).task.report).toMatchObject({model:'GPT-6.2 Astra',effort:'medium',pickerOpen:true});
  const key=(k:string,n:number)=>f.send({operation:'effort-action',taskId:seen.task.requestId,selectionAction:'select-effort',option:{effort:'High'},
    action:{operation:'key',key:k,modifiers:[],requestId:'slider_key_'+n,observationId:seen.observationId}});
  // Away from the requested level is still refused; toward it is one step.
  await expect(key('ArrowLeft',1)).rejects.toThrow('요청된 모델·에포트만');
  expect((await key('ArrowRight',2)).receipt.state).toBe('dispatched-unverified');
  expect(f.calls.filter(c=>c.operation==='scope-key')).toEqual([expect.objectContaining({key:'ArrowRight'})]);
  seen=await f.observe(seen);
  expect((await f.report(seen)).task.report).toMatchObject({model:'GPT-6.2 Astra',effort:'high',pickerOpen:true});
  await f.send({operation:'effort-action',taskId:seen.task.requestId,selectionAction:'dismiss-picker',
    action:{operation:'key',key:'Escape',modifiers:[],requestId:'slider_escape',observationId:seen.observationId}});
  seen=await f.observe(seen);
  const done=await f.report(seen,true);
  expect(done.conversationContext).toMatchObject({model:'GPT-6.2 Astra',effort:'high',appliesFrom:'next-request'});
});

test('a two-step Codex slider move reports the level in between without stopping as a person\'s change',async()=>{
  // 2026-12-13 23:3x (v4365 real run): lowering High to Low took two ArrowLeft steps; the report of the Medium in between
  // was held as a manual change, so the conversation stopped half-way.
  const labels={sol:'GPT-6.2-Sol',astra:'GPT-6.2-Astra',screenSol:'GPT-6.2 Sol',screenAstra:'GPT-6.2 Astra'};
  const f=codexPickerFixture(true,labels,[{role:'popup',name:'$picker',ref:'e1'}]);
  let seen=await f.send(f.boundary());await f.report(seen);
  await f.click(seen,10,'open-picker');seen=await f.observe(seen);await f.report(seen);
  // This model pick lands on Low, two steps below the requested High.
  await f.click(seen,20,'select-model',{model:'GPT-6.2 Astra'});
  seen=await f.observe(seen);await f.report(seen);
  await f.click(seen,10,'open-picker');seen=await f.observe(seen);
  expect((await f.report(seen)).task.report).toMatchObject({model:'GPT-6.2 Astra',effort:'low',pickerOpen:true});
  const key=(n:number)=>f.send({operation:'effort-action',taskId:seen.task.requestId,selectionAction:'select-effort',option:{effort:'High'},
    action:{operation:'key',key:'ArrowRight',modifiers:[],requestId:'slider_step_'+n,observationId:seen.observationId}});
  await key(1);seen=await f.observe(seen);
  const between=await f.report(seen);
  expect(between.task.state).not.toBe('held');
  expect(between.task.report).toMatchObject({model:'GPT-6.2 Astra',effort:'medium',pickerOpen:true});
  await key(2);seen=await f.observe(seen);
  expect((await f.report(seen)).task.report).toMatchObject({effort:'high'});
  // Past the requested level is still refused.
  await expect(key(3)).rejects.toThrow('요청된 모델·에포트만');
  await f.send({operation:'effort-action',taskId:seen.task.requestId,selectionAction:'dismiss-picker',
    action:{operation:'key',key:'Escape',modifiers:[],requestId:'slider_step_escape',observationId:seen.observationId}});
  seen=await f.observe(seen);
  expect((await f.report(seen,true)).conversationContext).toMatchObject({model:'GPT-6.2 Astra',effort:'high',appliesFrom:'next-request'});
});

test('a Codex pick held by a protected window is not a person\'s change at the next boundary',async()=>{
  // 2026-12-13 23:53 (v4367 real run): the person took the Mac after the Astra pick, the slider key was refused
  // (protected-foreground) and that phase was held with its picker open. The next boundary saw Astra Medium, compared it
  // with the earlier Sol Medium and stopped the conversation as a manual change, although this host had made the pick.
  const labels={sol:'GPT-6.2-Sol',astra:'GPT-6.2-Astra',screenSol:'GPT-6.2 Sol',screenAstra:'GPT-6.2 Astra'};
  const f=codexPickerFixture(true,labels,[{role:'popup',name:'$picker',ref:'e1'},{role:'menuitem',name:'GPT-6.2 Astra',ref:'e3',value:'0'}]);
  let seen=await f.send(f.boundary());await f.report(seen);
  await f.click(seen,10,'open-picker');seen=await f.observe(seen);await f.report(seen);
  await f.click(seen,99,'select-model',{model:'GPT-6.2 Astra'});
  seen=await f.observe(seen);await f.report(seen);
  await f.click(seen,10,'open-picker');seen=await f.observe(seen);
  expect((await f.report(seen)).task.report).toMatchObject({model:'GPT-6.2 Astra',effort:'medium',pickerOpen:true});
  const refusing=async(b:any)=>b.operation==='scope-key'&&b.key==='ArrowRight'
    ?{success:true,receipt:{state:'refused',requestId:b.requestId,guardReason:'protected-foreground'}}:f.call(b);
  const held=await f.host.agent('source',{operation:'effort-action',taskId:seen.task.requestId,selectionAction:'select-effort',option:{effort:'High'},
    action:{operation:'key',key:'ArrowRight',modifiers:[],requestId:'held_key_1',observationId:seen.observationId}},refusing);
  expect(held.task).toMatchObject({state:'held',reason:'native-refused'});
  // The picker closed while the person used the Mac; the pick stays on screen.
  await f.call({operation:'scope-key',key:'Escape',requestId:'person_escape'});
  seen=await f.send(f.boundary('explicit_second'));
  const again=await f.report(seen);
  expect(again.task.state).not.toBe('held');
  expect(again.task.report).toMatchObject({model:'GPT-6.2 Astra',effort:'medium',pickerOpen:false});
  expect(again.task.selection).toMatchObject({modelId:'gpt-6.2-astra',effort:'high'});
  // The rest is one slider step: the model is already the selected one.
  await f.click(seen,10,'open-picker');seen=await f.observe(seen);await f.report(seen);
  await f.send({operation:'effort-action',taskId:seen.task.requestId,selectionAction:'select-effort',option:{effort:'High'},
    action:{operation:'key',key:'ArrowRight',modifiers:[],requestId:'held_key_2',observationId:seen.observationId}});
  seen=await f.observe(seen);await f.report(seen);
  await f.send({operation:'effort-action',taskId:seen.task.requestId,selectionAction:'dismiss-picker',
    action:{operation:'key',key:'Escape',modifiers:[],requestId:'held_escape',observationId:seen.observationId}});
  seen=await f.observe(seen);
  expect((await f.report(seen,true)).conversationContext).toMatchObject({model:'GPT-6.2 Astra',effort:'high',appliesFrom:'next-request'});
});

test('a Codex pick whose next read was refused is still this host\'s own pick after the connection restarts',async()=>{
  // 2026-12-14 03:09 (v4369 real run): the AgentsToZ window came forward right after the Sol pick; the next observe was refused
  // (protected-foreground), the phase became unknown and the connection restarted. The next boundary saw Sol on screen while the
  // turn records still said Astra, and held the phase as configuration-changed until the person ran a turn.
  const labels={sol:'GPT-6.2-Sol',astra:'GPT-6.2-Astra',screenSol:'GPT-6.2 Sol',screenAstra:'GPT-6.2 Astra'};
  const f=codexPickerFixture(true,labels,[{role:'popup',name:'$picker',ref:'e1'},{role:'menuitem',name:'GPT-6.2 Astra',ref:'e3',value:'0'}]);
  let seen=await f.send(f.boundary());await f.report(seen);
  await f.click(seen,10,'open-picker');seen=await f.observe(seen);await f.report(seen);
  await f.click(seen,99,'select-model',{model:'GPT-6.2 Astra'});
  const refusing=async(b:any)=>{if(b.operation==='scope-observe')throw Error('화면을 읽지 못했습니다: protected-foreground');return f.call(b);};
  await expect(f.host.agent('source',{operation:'effort-observe',taskId:seen.task.requestId},refusing)).rejects.toThrow('protected-foreground');
  const receipts=async(b:any)=>b.operation==='scope-receipt'?{success:true,receipt:{state:'dispatched-unverified',requestId:b.requestId}}:f.call(b);
  expect((await f.host.agent('source',{operation:'effort-receipt',taskId:seen.task.requestId},receipts)).task.state).toBe('held');
  await f.call({operation:'scope-key',key:'Escape',requestId:'person_escape'});
  seen=await f.send(f.boundary('after_restart'));
  const again=await f.report(seen);
  expect(again.task.state).not.toBe('held');
  expect(again.task.report).toMatchObject({model:'GPT-6.2 Astra',pickerOpen:false});
  expect(again.task.selection).toMatchObject({modelId:'gpt-6.2-astra',effort:'high'});
  // A model this host did not pick is still the person's: the same restart with Sol never picked holds as before.
  const g=codexPickerFixture(true,labels,[{role:'popup',name:'$picker',ref:'e1'},{role:'menuitem',name:'GPT-6.2 Astra',ref:'e3',value:'0'}]);
  await g.call({operation:'scope-act',ref:'e3',action:'press',requestId:'person_pick'});
  const theirs=await g.report(await g.send(g.boundary('person_first')));
  expect(theirs.task).toMatchObject({state:'held',reason:'configuration-changed'});
});

test('this host\'s own pick outlives a sidecar restart for ten minutes, and only through its saved file',async()=>{
  // 2026-12-14 18:33 (v4411 real run, Claude Desktop): the automatic pair picked Sonnet 5.5 at 18:29; the app update at 18:32
  // restarted the sidecar; the next automatic boundary saw Sonnet on screen and Opus in the last turn and held it as
  // configuration-changed until the person ran a turn. The picks now live in a file for their ten minutes.
  const labels={sol:'GPT-6.2-Sol',astra:'GPT-6.2-Astra',screenSol:'GPT-6.2 Sol',screenAstra:'GPT-6.2 Astra'};
  const popups=[{role:'popup',name:'$picker',ref:'e1'},{role:'menuitem',name:'GPT-6.2 Astra',ref:'e3',value:'0'}];
  const pickThenRestart=async(store?:ComputerUseEffortOwnPicksStore,wait=0)=>{
    const f=codexPickerFixture(true,labels,popups,store);
    let seen=await f.send(f.boundary());await f.report(seen);
    await f.click(seen,10,'open-picker');seen=await f.observe(seen);await f.report(seen);
    await f.click(seen,99,'select-model',{model:'GPT-6.2 Astra'});
    f.restart();f.advance(wait);
    return f.report(await f.send(f.boundary('after_update')));
  };
  const store=computerUseEffortOwnPicksMemory();
  const kept=await pickThenRestart(store);
  expect(kept.task.state).not.toBe('held');
  expect(kept.task.selection).toMatchObject({modelId:'gpt-6.2-astra',effort:'high'});
  expect(store.saved()).toEqual([expect.objectContaining({bundleId:'com.openai.codex',modelId:'gpt-6.2-astra',model:'GPT-6.2-Astra'})]);
  // Without the file the restart forgets the pick and holds, as before; so does a pick older than ten minutes.
  expect((await pickThenRestart()).task).toMatchObject({state:'held',reason:'configuration-changed'});
  expect((await pickThenRestart(computerUseEffortOwnPicksMemory(),600_001)).task).toMatchObject({state:'held',reason:'configuration-changed'});
  // A store that cannot be read or written is no picks: nothing throws and the boundary holds.
  const broken={read:()=>{throw Error('unreadable');},write:()=>{throw Error('read-only');}};
  expect((await pickThenRestart(broken)).task).toMatchObject({state:'held',reason:'configuration-changed'});
  // The file format is strict: an extra field or an unknown version reads as nothing.
  expect(parseComputerUseEffortOwnPicks({schemaVersion:1,picks:[{bundleId:'b',conversation:'c',modelId:'m',model:'M',at:1}]})).toHaveLength(1);
  expect(parseComputerUseEffortOwnPicks({schemaVersion:1,picks:[{bundleId:'b',conversation:'c',modelId:'m',model:'M',at:1,extra:1}]})).toBeNull();
  expect(parseComputerUseEffortOwnPicks({schemaVersion:2,picks:[]})).toBeNull();
});

test('a pair AgentsToZ confirmed after the last turn is not a configuration change, across a restart for ten minutes',async()=>{
  // 2026-12-14 19:47 (v4420 real run, Codex 「Reverse beacon」): the last turn ran GPT-6.2 Astra/high; at 19:17 an automatic
  // phase picked Sol/Light (its ten own-pick minutes long gone). At 19:47 a demanding phase raised the effort only, Sol Light →
  // High, and finished on the closed picker. The routine boundary after it (pair Astra → Sol) compared the screen model with
  // the last turn's and held as configuration-changed — with or without the sidecar restart in between.
  const codex='com.openai.codex',conversation='Reverse beacon';
  const scenario=async(o:{store?:ComputerUseEffortConfirmedStore;restart?:boolean;wait?:number;touch?:string}={})=>{
    let now=2000000,model='Sol',effort='low',pickerOpen=false,seq=0;
    const turn={turnId:'astra-turn',model:'gpt-6.2-astra',effort:'high',observedAt:1000000};
    const make=()=>{const h=new ComputerUseEffort(()=>++now,true,undefined,async()=>({starting:turn,
      modelPair:(tier:string)=>({current:{model:'Astra',modelId:'gpt-6.2-astra'},
        selected:tier==='low'?{model:'Sol',modelId:'gpt-6.2-sol'}:{model:'Astra',modelId:'gpt-6.2-astra'}}),
      mark:()=>()=>({state:'awaiting-next-request'})}));if(o.store)h.setConfirmedStore(o.store);return h;};
    let host=make();
    const call=async(body:any):Promise<any>=>{
      if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'application',application:{bundleId:codex}},owner:'agent'}]};
      if(body.operation==='scope-observe')return {success:true,observationId:'obs_'+(++seq),observation:{foreground:{bundleId:codex}},image:{data:'AAAA'}};
      if(body.operation==='scope-click'){if(body.x===10)pickerOpen=true;return {success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}};}
      if(body.operation==='scope-key'){
        const levels=['low','medium','high','xhigh'],at=levels.indexOf(effort);
        if(pickerOpen&&body.key==='ArrowRight'&&at<levels.length-1)effort=levels[at+1]!;
        if(body.key==='Escape')pickerOpen=false;
        return {success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}};
      }
      throw Error('Unexpected native input');
    };
    const send=(input:any)=>host.agent('source',input,call);
    const report=(seen:any,finish=false)=>send({operation:'effort-report',taskId:seen.task.requestId,observationId:seen.observationId,
      conversation,model,effort,composerEmpty:true,pickerOpen,finish});
    const act=(seen:any,selectionAction:string,action:object,option?:object)=>send({operation:'effort-action',taskId:seen.task.requestId,selectionAction,
      ...(option?{option}:{}),action:{requestId:'confirmed_action_'+(++seq),observationId:seen.observationId,...action}});
    const observe=(seen:any)=>send({operation:'effort-observe',taskId:seen.task.requestId});
    const boundary=(requestId:string,phase:string,context:string)=>send({operation:'effort-boundary',requestId,phase,context,bundleId:codex,conversation,automaticModel:true});
    // Phase 1: demanding, effort only (the pair for high is the current model).
    let seen=await boundary('phase_raise','implementation','Unresolved concurrency bug: two writers race on a shared lock file across processes.');
    expect(seen.task.requested).toBe('high');
    await report(seen);
    await act(seen,'open-picker',{operation:'click',displayId:'display_fixture',x:10,y:10,button:'left',clickCount:1});
    for(let i=0;i<2;i++){seen=await observe(seen);await report(seen);await act(seen,'select-effort',{operation:'key',key:'ArrowRight'},{effort:'High'});}
    seen=await observe(seen);await report(seen);await act(seen,'dismiss-picker',{operation:'key',key:'Escape'});
    seen=await observe(seen);
    expect((await report(seen,true)).task).toMatchObject({state:'screen-observed'});
    expect([model,effort]).toEqual(['Sol','high']);
    if(o.restart)host=make();
    if(o.wait)now+=o.wait;
    if(o.touch)effort=o.touch;
    // Phase 2: routine (the pair for low is Sol, the last turn's model Astra).
    seen=await boundary('phase_routine','handoff','Routine handoff: write a short summary of what changed; no code changes.');
    expect(seen.task.requested).toBe('low');
    return report(seen);
  };
  // Without a restart: held before this fix.
  expect((await scenario()).task.state).not.toBe('held');
  const store=computerUseEffortConfirmedMemory();
  expect((await scenario({store,restart:true})).task.state).not.toBe('held');
  expect(store.saved()).toEqual([expect.objectContaining({bundleId:'com.openai.codex',conversation:'Reverse beacon',model:'Sol',effort:'high'})]);
  // Not kept: a restart without the file, or one after ten minutes, holds as before.
  expect((await scenario({restart:true})).task).toMatchObject({state:'held',reason:'configuration-changed'});
  expect((await scenario({store:computerUseEffortConfirmedMemory(),restart:true,wait:600_001})).task).toMatchObject({state:'held',reason:'configuration-changed'});
  // A screen that no longer shows the confirmed pair (someone moved the effort) is held, with or without a restart.
  expect((await scenario({touch:'medium'})).task.state).toBe('held');
  expect((await scenario({store:computerUseEffortConfirmedMemory(),restart:true,touch:'medium'})).task.state).toBe('held');
  // An unreadable store is no confirmations; nothing throws.
  const broken={read:()=>{throw Error('unreadable');},write:()=>{throw Error('read-only');}};
  expect((await scenario({store:broken,restart:true})).task).toMatchObject({state:'held',reason:'configuration-changed'});
  // The file format is strict.
  expect(parseComputerUseEffortConfirmed({schemaVersion:1,confirmed:[{bundleId:'b',conversation:'c',model:'M',effort:'high',at:1}]})).toHaveLength(1);
  expect(parseComputerUseEffortConfirmed({schemaVersion:1,confirmed:[{bundleId:'b',conversation:'c',model:'M',effort:'high',at:1,extra:1}]})).toBeNull();
  expect(parseComputerUseEffortConfirmed({schemaVersion:2,confirmed:[]})).toBeNull();
});

test('after a confirmed effort-only phase the automatic pair starts from the screen model, not the last turn\'s',async()=>{
  // 2026-12-14 20:04 (v4421 real run, Claude 「Effort QA ember reversal」): the last turn ran Sonnet / low; an older automatic
  // phase had left Opus on screen. A verification phase confirmed Opus / medium (no pair for medium). The routine phase after it
  // computed its pair from the turn's Sonnet — 「Sonnet → Sonnet」, none — and only lowered the effort on Opus.
  const codex='com.openai.codex',conversation='Shown pair';
  const label=(id:string)=>id==='gpt-6.2-astra'?'GPT-6.2-Astra':'GPT-6.2-Sol';
  const run=async(confirmFirst:boolean)=>{
    let now=2000000,model='Astra',effort='high',pickerOpen=false,seq=0;const marks:any[]=[];
    const turn={turnId:'sol-turn',model:'gpt-6.2-sol',effort:'low',observedAt:1000000};
    const host=new ComputerUseEffort(()=>++now,true,undefined,async()=>({starting:turn,
      modelPair:(tier:string,shown?:string)=>{
        const from=shown===undefined?turn.model:/astra/i.test(shown)?'gpt-6.2-astra':/sol/i.test(shown)?'gpt-6.2-sol':null;
        if(!from)return null;
        const to=tier==='high'?'gpt-6.2-astra':tier==='low'?'gpt-6.2-sol':from;
        return {current:{model:label(from),modelId:from},selected:{model:label(to),modelId:to}};
      },
      mark:(selection?:any,shown?:string)=>{marks.push({selection,shown});return ()=>({state:'awaiting-next-request'});}}));
    const call=async(body:any):Promise<any>=>{
      if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'application',application:{bundleId:codex}},owner:'agent'}]};
      if(body.operation==='scope-observe')return {success:true,observationId:'obs_'+(++seq),observation:{foreground:{bundleId:codex}},image:{data:'AAAA'}};
      if(body.operation==='scope-click'){if(body.x===10)pickerOpen=true;return {success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}};}
      if(body.operation==='scope-key'){
        const levels=['low','medium','high'],at=levels.indexOf(effort);
        if(pickerOpen&&body.key==='ArrowLeft'&&at>0)effort=levels[at-1]!;
        if(body.key==='Escape')pickerOpen=false;
        return {success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}};
      }
      throw Error('Unexpected native input');
    };
    const send=(input:any)=>host.agent('source',input,call);
    const report=(seen:any,finish=false)=>send({operation:'effort-report',taskId:seen.task.requestId,observationId:seen.observationId,
      conversation,model,effort,composerEmpty:true,pickerOpen,finish});
    const act=(seen:any,selectionAction:string,action:object,option?:object)=>send({operation:'effort-action',taskId:seen.task.requestId,selectionAction,
      ...(option?{option}:{}),action:{requestId:'shown_action_'+(++seq),observationId:seen.observationId,...action}});
    const observe=(seen:any)=>send({operation:'effort-observe',taskId:seen.task.requestId});
    const boundary=(requestId:string,phase:string,context:string)=>send({operation:'effort-boundary',requestId,phase,context,bundleId:codex,conversation,automaticModel:true});
    if(confirmFirst){
      let seen=await boundary('phase_verify','verification','Run the test suites and read the failures.');
      expect(seen.task.requested).toBe('medium');
      expect((await report(seen)).task.selection).toBeUndefined();
      await act(seen,'open-picker',{operation:'click',displayId:'display_fixture',x:10,y:10,button:'left',clickCount:1});
      seen=await observe(seen);await report(seen);
      await act(seen,'select-effort',{operation:'key',key:'ArrowLeft'},{effort:'Medium'});
      seen=await observe(seen);await report(seen);
      await act(seen,'dismiss-picker',{operation:'key',key:'Escape'});
      seen=await observe(seen);
      expect((await report(seen,true)).task.state).toBe('screen-observed');
      expect([model,effort]).toEqual(['Astra','medium']);
    } else effort='medium';
    const seen=await boundary('phase_routine','handoff','Routine handoff: write a short summary of what changed; no code changes.');
    expect(seen.task.requested).toBe('low');
    return {task:(await report(seen)).task,marks};
  };
  const confirmed=await run(true);
  expect(confirmed.task.state).not.toBe('held');
  expect(confirmed.task.selection).toEqual({model:'GPT-6.2-Sol',modelId:'gpt-6.2-sol',effort:'low'});
  // A screen model nobody confirmed keeps the old answer: the pair from the turn's model (none here), effort only.
  const unconfirmed=await run(false);
  expect(unconfirmed.task.state).not.toBe('held');
  expect(unconfirmed.task.selection).toBeUndefined();
});

test('an authorized Codex phase selects the pair from the bound catalog and reads the actual next turn',async()=>{
  for(const ownApp of [false,true]){
    const f=codexPickerFixture(true);
    const {operation:_,...request}=f.boundary();
    const boundary=computerUseEffortMcpRequest({operation:'boundary',...request});
    let seen;
    let controller='source';
    if(ownApp){
      f.host.setHelper({dispatch:async()=>'sent'});
      const caller={state:'known' as const,bundleIds:['com.openai.codex']};
      const ask=()=>f.host.agent('source',boundary,f.call,caller);
      const {conversation:__unused,...withoutTitle}=boundary;
      await expect(f.host.agent('source',withoutTitle,f.call,caller)).rejects.toThrow('정확한 대화 이름');
      const delegated=await ask();
      expect((await ask()).helperJob.jobId).toBe(delegated.helperJob.jobId);
      expect(f.calls).toHaveLength(0);
      controller='helper';
      seen=await f.host.agent(controller,{operation:'effort-claim',jobId:delegated.helperJob.jobId},f.call,
        {state:'known',bundleIds:['com.anthropic.claudefordesktop']});
    }else{
      seen=await f.send(boundary);
      await expect(f.send({...boundary,automaticModel:undefined})).rejects.toThrow();
    }
    expect(seen.task.selection).toBeUndefined();
    expect((await f.report(seen,false,{},controller)).task.selection).toEqual(f.selection);
    await f.click(seen,10,'open-picker',undefined,controller);
    seen=await f.observe(seen,controller);await f.report(seen,false,{},controller);
    await f.click(seen,30,'select-pair',{model:'Astra',effort:'High'},controller);
    seen=await f.observe(seen,controller);
    const done=await f.report(seen,true,{},controller);
    expect(done.conversationContext).toMatchObject({previousModel:'Sol',model:'Astra',effort:'high',appliesFrom:'next-request'});
    f.apply();
    expect((await f.send({operation:'effort-status'})).conversationContext.runtime).toMatchObject({
      matches:true,next:{model:'gpt-6.2-astra',effort:'high'},
    });
    expect(f.calls.filter(call=>call.operation==='scope-click')).toHaveLength(2);
  }
});

test('automatic Codex model selection holds on changed screen values and preserves a pinned effort',async()=>{
  for(const [effort,reason] of [['low','configuration-changed'],['xhigh','preserved-current']]){
    const f=codexPickerFixture(true),seen=await f.send(f.boundary());
    const result=await f.report(seen,false,{effort});
    expect(result.task).toMatchObject({state:'held',reason,actions:0});
    expect(result.task.selection).toBeUndefined();
    expect(f.calls.some(call=>call.operation==='scope-click')).toBe(false);
  }
  for(const request of [
    {operation:'status',automaticModel:true},
    {operation:'boundary',bundleId,automaticModel:true},
    {operation:'boundary',bundleId:'com.openai.codex',conversation:'  ',automaticModel:true},
    {operation:'boundary',bundleId:'com.openai.codex',conversation:'Exact title',automaticModel:true,selection:{}},
  ])expect(()=>computerUseEffortMcpRequest(request)).toThrow();
});

test('a Codex model pick that Codex also saves as its CLI default goes on and says so in one line; another change stops',async()=>{
  // 2026-12-13 v4347 real run: the pick wrote `model`/`model_reasoning_effort` to ~/.codex/config.toml and the fence stopped
  // the conversation. Owner decision the same day: model auto stays on for Codex, so that write is expected.
  for(const other of [false,true]){
    const f=codexPickerFixture();
    let codex={rest:'rest',model:'gpt-6.2-sol',effort:'high'},sha='before';
    f.host.setScopeFence({take:()=>({takenAt:0,globals:{'~/.codex/config.toml':{state:'file',size:1,sha256:sha}},codex:{...codex}})});
    let seen=await f.send(f.boundary());await f.report(seen);
    await f.click(seen,10,'open-picker');
    seen=await f.observe(seen);await f.report(seen);
    await f.click(seen,30,'select-pair',{model:'Astra',effort:'High'});
    codex={rest:other?'trust line added':'rest',model:'gpt-6.2-astra',effort:'medium'};sha='after';
    seen=await f.observe(seen);
    const done=await f.report(seen,true);
    if(other){expect(done.scopeChanged).toEqual({changes:['~/.codex/config.toml']});continue;}
    expect(done.scopeChanged).toBeUndefined();expect(done.task.reason).toBe('agent-observed-selection');
    expect(done.conversationContext.launchDefault).toMatchObject({changed:true,line:expect.stringContaining('model gpt-6.2-astra')});
  }
});

test('Codex separate model and effort rows tolerate only the expected model and its initial effort',async()=>{
  const f=codexPickerFixture();let seen=await f.send(f.boundary());
  await f.report(seen);await f.click(seen,10,'open-picker');
  seen=await f.observe(seen);await f.report(seen);
  await f.click(seen,20,'select-model',{model:'Astra'});
  seen=await f.observe(seen);expect((await f.report(seen)).task.report).toMatchObject({model:'Astra',effort:'low'});
  await f.click(seen,10,'open-picker');seen=await f.observe(seen);await f.report(seen);
  await f.click(seen,25,'select-effort',{effort:'Extended'});
  seen=await f.observe(seen);
  expect((await f.report(seen,true)).conversationContext).toMatchObject({model:'Astra',effort:'high'});
});

test('only the exact authorized conversation can change model and another connection cannot race it',async()=>{
  const f=codexPickerFixture();const seen=await f.send(f.boundary());
  await expect(f.send(f.boundary('explicit_other'),'other')).rejects.toThrow('다른 연결');
  await f.report(seen);
  await expect(f.click(seen,30,'select-pair',{model:'Astra',effort:'high'})).rejects.toThrow('선택창');
  expect((await f.report(seen,false,{model:'Astra'})).task.reason).toBe('manual-change');
  expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(0);
  expect((await f.send(f.boundary('unsupported_phase',{bundleId})))).toMatchObject({skipped:'selection-unsupported'});
});

test('self-app model selection uses the existing helper and routes new evidence to its origin only',async()=>{
  const f=codexPickerFixture();
  f.host.setHelper({dispatch:async()=>'sent'});
  const locked=f.boundary();
  const queued=await f.host.agent('source',locked,f.call,{state:'known',bundleIds:[locked.bundleId]});
  expect(queued.helperJob).toMatchObject({helper:'claude',selection:f.selection});
  expect(f.calls).toEqual([]);
  const helper='helper';
  let seen=await f.host.agent(helper,{operation:'effort-claim',jobId:queued.helperJob.jobId},f.call,{state:'known',bundleIds:[]});
  await f.report(seen,false,{},helper);await f.click(seen,10,'open-picker',undefined,helper);
  seen=await f.observe(seen,helper);await f.report(seen,false,{},helper);
  await f.click(seen,30,'select-pair',{model:'Astra',effort:'high'},helper);
  seen=await f.observe(seen,helper);await f.report(seen,true,{},helper);
  f.apply();
  expect((await f.send({operation:'effort-status'})).conversationContext).toMatchObject({model:'Astra',runtime:{state:'observed',matches:true}});
  expect((await f.send({operation:'effort-status'},'other')).conversationContext).toBeUndefined();
});

test('an unsupported second option reports the actual partially selected model without claiming the requested pair',async()=>{
  const f=codexPickerFixture();let seen=await f.send(f.boundary());
  await f.report(seen);await f.click(seen,10,'open-picker');
  seen=await f.observe(seen);await f.report(seen);
  await f.click(seen,20,'select-model',{model:'Astra'});
  seen=await f.observe(seen);await f.report(seen);
  const held=await f.send({operation:'effort-hold',taskId:seen.task.requestId,reason:'unsupported-picker'});
  expect(held).toMatchObject({task:{state:'held',reason:'unsupported-picker',report:{model:'Astra',effort:'low'}},
    verification:'agent-screen-observation'});
  expect(held.conversationContext).toBeUndefined();
  // A helper's own hold at the picker reaches the person's 「최근 멈춤·보류」 too (it used to stay in the job only).
  expect(f.host.attention().map(a=>a.code)).toEqual(['picker-held']);
  const next=await f.send(f.boundary('explicit_after_hold'));
  expect((await f.report(next)).task.conversationStart).toMatchObject({model:'Astra',effort:'low'});
});

test.each([
  ['com.anthropic.claudefordesktop','Sonnet 5.5','Opus 5.5','claude-opus-5-5','anthropic',false],
  ['com.anthropic.claudefordesktop','Sonnet 5.5','Opus 5.5','claude-opus-5-5','anthropic',true],
  ['com.nousresearch.hermes','claude-sonnet-5-5','claude-opus-5-5','claude-opus-5-5','anthropic',false],
  ['com.google.antigravity','Gemini 4 Neon','Gemini 4 Carbon','gemini-4-carbon-high','google',false],
  ['com.stablyai.orca','GPT 6.2 Sol','GPT-6-Luna','gpt-6-luna','codex',false],
  ['sh.paseo.desktop','GPT-6.2-Sol','GPT-6.2-Astra','gpt-6.2-astra','codex',false],
])('%s requires a provider-matched conversation-only picker and reports its actual screen result',async(bundleId,oldModel,model,modelId,provider,automatic)=>{
  const before={turnId:'before',model:'claude-sonnet-5-5',effort:'medium',observedAt:999999};
  const next={turnId:'after',model:modelId,effort:'high',observedAt:1000001};
  let marked=false;
  const host=new ComputerUseEffort(()=>1000000,true,undefined,undefined,automatic?async(_title,requested)=>{
    expect(requested).toEqual({effort:'high'});
    return {starting:before,modelPair:()=>({current:{model:oldModel,modelId:before.model},selected:{model,modelId}}),mark(override){
      expect(override).toEqual({model,modelId,effort:'high',provider});
      marked=true;
      return ()=>({state:'observed',source:'claude-desktop-transcript',matches:true,previous:before,next});
    }};
  }:undefined);
  const conversation='허용한 단일 대화', selection={model,modelId,effort:'high',provider};
  // Orca (「변형 A」, 2026-12-05): no session-only label; the scope fence checks the new-chat default instead.
  const orca=bundleId==='com.stablyai.orca';
  if(orca)host.setScopeFence({take:()=>({takenAt:0,globals:{}})});
  let seq=0,current=oldModel,level='medium',open=false;
  const nativeClicks:number[]=[];
  const call=async(body:any)=>{
    if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'application',application:{bundleId}},owner:'agent'}]};
    if(body.operation==='scope-observe')return {success:true,observationId:'external_'+(++seq),observation:{foreground:{bundleId}},image:{data:'AAAA'}};
    if(body.operation==='scope-click'){
      nativeClicks.push(body.x);open=body.x===10;
      if(!open){current=model;level='high';}
      return {success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}};
    }
    throw Error('Unexpected native input');
  };
  const invoke=(args:any):Promise<any>=>host.agent('caller',args,call);
  const support=(await invoke({operation:'effort-status'})).selectionSupport;
  expect(support.find((entry:{bundleId:string})=>entry.bundleId===bundleId)?.automaticModel).toBe(automatic);
  const taskId='external_pair';
  const callOptions={requestId:taskId,phase:automatic?'planning':'implementation',context:'구현',bundleId,conversation,
    ...(automatic?{automaticModel:true}:{selection})};
  let seen=await invoke(computerUseEffortMcpRequest({operation:'boundary',...callOptions}));
  const report=(finish=false)=>invoke({operation:'effort-report',taskId,conversation,observationId:seen.observationId,
    model:current,effort:level,provider,composerEmpty:true,pickerOpen:open,finish,...(orca?{chatKind:'structured'}:{})});
  const click=(x:number,selectionAction:string,option?:object)=>invoke({operation:'effort-action',taskId,selectionAction,
    ...(option?{option}:{}),action:{operation:'click',requestId:'external_click_'+seq,observationId:seen.observationId,
      displayId:'display_fixture',x,y:10,button:'left',clickCount:1}});
  const baseline=await report();
  expect(baseline.task.conversationStart).toMatchObject({model:oldModel,effort:'medium'});
  if(automatic)expect(baseline.task.selection).toEqual(selection);
  await click(10,'open-picker');
  seen=await invoke({operation:'effort-observe',taskId});await report();
  const needsScopeLabel=['com.anthropic.claudefordesktop','com.google.antigravity'].includes(bundleId);
  const unscoped={model,effort:'High',scope:'conversation',provider};
  if(needsScopeLabel)await expect(click(20,'select-pair',unscoped)).rejects.toThrow('scopeLabel');
  const option={...unscoped,...(needsScopeLabel?{scopeLabel:'This session only'}:{})};
  await expect(click(20,'select-pair',{...option,scope:'global'})).rejects.toThrow('일치');
  await expect(click(20,'select-pair',{...option,provider:'custom'})).rejects.toThrow('일치');
  await click(20,'select-pair',option);
  seen=await invoke({operation:'effort-observe',taskId});
  expect((await report(true)).conversationContext).toMatchObject({
    previousModel:oldModel,previousEffort:'medium',model,effort:'high',appliesFrom:'next-request',
    verification:'agent-screen-observation',runtime:automatic?{state:'observed',source:'claude-desktop-transcript',matches:true,next}
      :{state:'unavailable',reason:'runtime-adapter-unavailable'},
  });
  expect(marked).toBe(automatic===true);
  expect(nativeClicks).toEqual([10,20]);
});

test('Orca effort-only automation waits for the scope fence: without it nothing is opened',async()=>{
  let nativeCalls=0;
  const host=new ComputerUseEffort(()=>1000000,true);
  const call=async()=>{nativeCalls++;return {success:true};};
  const bundleId='com.stablyai.orca';
  const out=await host.agent('caller',{operation:'effort-boundary',requestId:'orca_effort_only',
    bundleId,conversation:'Existing chat',phase:'implementation',context:'Resolve the deadlock'},call);
  expect(out).toMatchObject({success:true,skipped:'scope-unconfirmed'});
  expect(out.guidance).toContain('new-chat default');
  expect(nativeCalls).toBe(0);
});

test('automatic effort reports the next actual turn through normal status', async () => {
  let requests = 0, checkpoints = 0, didSubmit = false;
  const previous = {turnId:'prior', model:'claude-sonnet', effort:'medium', observedAt:999};
  const next = {turnId:'next', model:'claude-sonnet', effort:'medium', observedAt:1001};
  const f = fixture(undefined, async (conversation, selection) => {
    requests++;
    expect(conversation).toBe(target.conversation);
    expect(selection).toEqual({effort:'high'});
    return {starting:previous, mark() {
      checkpoints++;
      return () => didSubmit
        ? {state:'observed', source:'claude-desktop-transcript', matches:false, previous, next}
        : {state:'awaiting-next-request'};
    }};
  });
  const id = 'phase_0001';
  let screen = await f.begin();
  const baseline = await f.report(id, screen);
  expect(baseline.task.conversationStart.runtime).toEqual(previous);
  await f.click(id, screen, 10);
  screen = await f.send({operation:'effort-observe', taskId:id});
  await f.report(id, screen);
  await f.click(id, screen, 20);
  screen = await f.send({operation:'effort-observe', taskId:id});
  expect((await f.report(id, screen, true)).conversationContext.runtime).toEqual({state:'awaiting-next-request'});
  didSubmit = true;
  expect((await f.send({operation:'effort-status'})).conversationContext.runtime).toMatchObject({
    state:'observed', matches:false, next,
  });
  expect(requests).toBe(1);
  expect(checkpoints).toBe(1);
});

// 2026-12-13: a real Paseo run held provider-unconfirmed because the request said 「Claude」 and Paseo's own provider id is
// `claude`. Each app's provider id and visible label are one provider, in any case; another vendor never is.
test.each([
  ['sh.paseo.desktop','Claude','claude',true],
  ['sh.paseo.desktop','CLAUDE ','claude',true],
  ['sh.paseo.desktop','Oh My Pi','omp',true],
  ['sh.paseo.desktop','OpenCode','opencode',true],
  ['sh.paseo.desktop','Claude','opencode',false],
  ['sh.paseo.desktop','Anthropic','claude',false],
  ['sh.paseo.desktop','Codex','claude',false],
  ['com.nousresearch.hermes','OpenAI Codex','openai-codex',true],
  ['com.nousresearch.hermes','Anthropic','anthropic',true],
  ['com.nousresearch.hermes','Nous Portal','nous',true],
  ['com.nousresearch.hermes','OpenAI API','openai-codex',false],
  ['com.nousresearch.hermes','OpenRouter','anthropic',false],
  ['com.nousresearch.hermes','Claude','anthropic',false],
  ['com.nousresearch.hermes','Z.AI / GLM','z.ai /  glm',true],
  ['com.stablyai.orca','Claude','claude',true],
  ['com.stablyai.orca','Codex','claude',false],
  ['com.anthropic.claudefordesktop','Anthropic','anthropic',true],
  ['com.openai.codex','OpenAI','openai',true],
  ['com.google.antigravity','Google','google',true],
  ['com.google.antigravity','Anthropic','google',false],
])('%s: provider %p and %p are the same provider: %p',(app,a,b,same)=>{
  expect(sameDesktopProvider(app,a,b)).toBe(same);
  expect(sameDesktopProvider(app,b,a)).toBe(same);
});

test('the host compares a desktop provider by the app\'s provider id, never by the spelling',()=>{
  expect(sameDesktopProvider('sh.paseo.desktop',undefined,undefined)).toBe(false);
  expect(desktopProviderId('sh.paseo.desktop','  ')).toBeUndefined();
  // Hermes, Orca and Paseo: the request and the screen meet at the app's id.
  for(const [app,requested,shown,model] of [
    ['sh.paseo.desktop','Claude','claude','Opus 5.5'],['sh.paseo.desktop','claude','Claude','Opus 5.5'],
    ['com.nousresearch.hermes','OpenAI Codex','openai-codex','gpt-6.2-astra'],['com.stablyai.orca','Codex','codex','GPT-6-Luna'],
  ] as const){
    const selection={model,modelId:'model-id',effort:'high' as const,provider:requested};
    expect(desktopSelectionProvider(app,selection)).toBeDefined();
    expect(desktopModelProvider(app,model,shown)).toBe(desktopSelectionProvider(app,selection));
  }
  expect(desktopModelProvider('sh.paseo.desktop','Opus 5.5','opencode'))
    .not.toBe(desktopSelectionProvider('sh.paseo.desktop',{model:'Opus 5.5',modelId:'claude-opus-5-5',effort:'high',provider:'Claude'}));
  // The vendor-bound apps accept their own vendor in any case and nothing else.
  expect(desktopSelectionProvider('com.anthropic.claudefordesktop',{model:'Opus 5.5',modelId:'claude-opus-5-5',effort:'high',provider:'Anthropic'})).toBe('anthropic');
  expect(desktopSelectionProvider('com.anthropic.claudefordesktop',{model:'Opus 5.5',modelId:'claude-opus-5-5',effort:'high',provider:'OpenRouter'})).toBeUndefined();
  expect(desktopModelProvider('com.google.antigravity','Gemini 4 Carbon','Google')).toBe('google');
  expect(desktopModelProvider('com.google.antigravity','Gemini 4 Carbon','OpenAI')).toBeUndefined();
  expect(desktopSelectionProvider('com.openai.codex',{model:'Astra',modelId:'gpt-6.2-astra',effort:'high',provider:'OpenAI'})).toBe('openai');
});

test('a provider name with no app beside it becomes an id only when one id in the whole table has that name',()=>{
  for(const [name,id] of [['OpenAI Codex','openai-codex'],['Nous Portal','nous'],['Oh My Pi','omp'],['Claude','claude'],['Anthropic','anthropic'],
    ['GitHub Copilot','copilot'],['Copilot','copilot'],['Kimi / Moonshot','kimi-coding'],['Google','google'],['OpenAI','openai'],['xAI','xai']] as const)
    expect(desktopProviderIdAnyApp(name)).toBe(id);
  expect(desktopProviderIdAnyApp(' Brand  New ')).toBe('brand new');
  expect(desktopProviderIdAnyApp('')).toBeUndefined();
  // Every app's own fold agrees with the app-less fold for that app's ids and labels.
  for(const app of ['sh.paseo.desktop','com.nousresearch.hermes','com.stablyai.orca','com.anthropic.claudefordesktop','com.openai.codex','com.google.antigravity'])
    for(const name of ['Claude','claude','OpenAI Codex','Oh My Pi','Anthropic','OpenAI','Google','Nous Portal','Z.AI / GLM'])
      if(desktopProviderId(app,name)!==name.toLowerCase())expect(desktopProviderIdAnyApp(name)).toBe(desktopProviderId(app,name)!);
});

test('the MCP request carries one provider spelling: the app\'s id in a boundary, folded case in a report or option',()=>{
  const boundary=computerUseEffortMcpRequest({operation:'boundary',requestId:'paseo_case',phase:'planning',context:'설계',
    bundleId:'sh.paseo.desktop',conversation:'Paseo chat',selection:{model:'Opus 5.5',modelId:'claude-opus-5-5',effort:'high',provider:'Claude'}});
  expect(boundary.selection).toEqual({model:'Opus 5.5',modelId:'claude-opus-5-5',effort:'high',provider:'claude'});
  const hermes=computerUseEffortMcpRequest({operation:'boundary',requestId:'hermes_label',phase:'planning',context:'설계',
    bundleId:'com.nousresearch.hermes',conversation:'Hermes chat',selection:{model:'GPT 6.2 Astra',modelId:'gpt-6.2-astra',effort:'high',provider:'OpenAI Codex'}});
  expect((hermes.selection as {provider:string}).provider).toBe('openai-codex');
  const report=computerUseEffortMcpRequest({operation:'report',taskId:'t',observationId:'o',conversation:'c',model:'m',effort:'high',
    composerEmpty:true,pickerOpen:false,provider:'Claude'});
  expect(report.provider).toBe('claude');
  const screen=computerUseEffortMcpRequest({operation:'report',taskId:'t',observationId:'o',screen:{conversation:'c',model:'m',effort:'high',
    composerEmpty:true,pickerOpen:false,provider:'  OpenAI  Codex '}});
  // A report has no app in it: a name that is one provider's label in the table becomes that id (Hermes 「OpenAI Codex」),
  // so the host's exact click check meets the request's id. The host still compares it within the task's app.
  expect((screen.screen as {provider:string}).provider).toBe('openai-codex');
  const unknown=computerUseEffortMcpRequest({operation:'report',taskId:'t',provider:'  Some  New Provider '});
  expect(unknown.provider).toBe('some new provider');
  const action=computerUseEffortMcpRequest({operation:'action',taskId:'t',selectionAction:'select-pair',
    option:{model:'Opus 5.5',effort:'High',scope:'conversation',provider:'Claude'},action:{operation:'click',requestId:'r',observationId:'o'}});
  expect(action.option).toEqual({model:'Opus 5.5',effort:'High',scope:'conversation',provider:'claude'});
  // Another company's name never becomes this provider's id: 「Anthropic」 stays `anthropic`, which is not Paseo's `claude`.
  const vendor=computerUseEffortMcpRequest({operation:'action',taskId:'t',selectionAction:'select-pair',
    option:{model:'Opus 5.5',effort:'High',scope:'conversation',provider:'Anthropic'},action:{operation:'click',requestId:'r',observationId:'o'}});
  expect((vendor.option as {provider:string}).provider).toBe('anthropic');
  // Not a string: left for the host to reject, never rewritten into a valid provider.
  expect(computerUseEffortMcpRequest({operation:'report',taskId:'t',provider:7}).provider).toBe(7);
});

test.each([
  ['sh.paseo.desktop','Claude','claude','Claude','Sonnet 5.5','Opus 5.5','claude-opus-5-5',true],
  ['sh.paseo.desktop','Claude','Claude','claude','Sonnet 5.5','Opus 5.5','claude-opus-5-5',true],
  ['com.nousresearch.hermes','OpenAI Codex','openai-codex','openai-codex','gpt-6.2-sol','gpt-6.2-astra','gpt-6.2-astra',true],
  ['com.stablyai.orca','Codex','codex','Codex','GPT 6.2 Sol','GPT-6-Luna','gpt-6-luna',true],
  // Review 2026-12-13: the visible name in all three places, or the id requested and only the option named — these clicked
  // before the provider table and must still click (the click check compares the option exactly).
  ['com.nousresearch.hermes','OpenAI Codex','OpenAI Codex','OpenAI Codex','gpt-6.2-sol','gpt-6.2-astra','gpt-6.2-astra',true],
  ['com.nousresearch.hermes','Nous Portal','Nous Portal','Nous Portal','hermes-4','hermes-5','hermes-5',true],
  ['com.nousresearch.hermes','openai-codex','OpenAI Codex','OpenAI Codex','gpt-6.2-sol','gpt-6.2-astra','gpt-6.2-astra',true],
  ['com.nousresearch.hermes','Z.AI / GLM','Z.AI / GLM','Z.AI / GLM','glm-5','glm-5.1','glm-5.1',true],
  ['sh.paseo.desktop','Oh My Pi','Oh My Pi','Oh My Pi','Sonnet 5.5','Opus 5.5','claude-opus-5-5',true],
  ['sh.paseo.desktop','claude','claude','Claude','Sonnet 5.5','Opus 5.5','claude-opus-5-5',true],
  ['sh.paseo.desktop','Claude','opencode','opencode','Sonnet 5.5','Opus 5.5','claude-opus-5-5',false],
])('%s: request provider %p, screen %p, option %p reaches the picker only for the same provider',
  async(app,requested,shown,echoed,oldModel,model,modelId,reaches)=>{
  const host=new ComputerUseEffort(()=>1000000,true);
  if(app==='com.stablyai.orca')host.setScopeFence({take:()=>({takenAt:0,globals:{}})});
  let seq=0,current=oldModel,level='medium',open=false;const clicks:number[]=[];
  const call=async(body:any)=>{
    if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'application',application:{bundleId:app}},owner:'agent'}]};
    if(body.operation==='scope-observe')return {success:true,observationId:'provider_'+(++seq),observation:{foreground:{bundleId:app}},image:{data:'AAAA'}};
    if(body.operation==='scope-click'){clicks.push(body.x);open=body.x===10;if(!open){current=model;level='high';}
      return {success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}};}
    throw Error('Unexpected native input');
  };
  // Every call goes through the MCP translator, as the helper's and the asking AI's calls do.
  const invoke=(args:any):Promise<any>=>host.agent('caller',computerUseEffortMcpRequest(args),call);
  const taskId='provider_pair',conversation='허용한 단일 대화';
  let seen=await invoke({operation:'boundary',requestId:taskId,phase:'implementation',context:'구현',bundleId:app,conversation,
    selection:{model,modelId,effort:'high',provider:requested}});
  const report=(finish=false)=>invoke({operation:'report',taskId,conversation,observationId:seen.observationId,model:current,effort:level,
    provider:shown,composerEmpty:true,pickerOpen:open,finish,...(app==='com.stablyai.orca'?{chatKind:'structured'}:{})});
  const baseline=await report();
  if(!reaches){
    expect(baseline.task).toMatchObject({state:'held',reason:'provider-unconfirmed'});
    expect(clicks).toEqual([]);
    return;
  }
  expect(baseline.task.state).not.toBe('held');
  const click=(x:number,selectionAction:string,option?:object)=>invoke({operation:'action',taskId,selectionAction,...(option?{option}:{}),
    action:{operation:'click',requestId:'provider_click_'+seq,observationId:seen.observationId,displayId:'display_fixture',x,y:10,button:'left',clickCount:1}});
  await click(10,'open-picker');
  seen=await invoke({operation:'observe',taskId});await report();
  // A different vendor's option is still refused at the click.
  await expect(click(20,'select-pair',{model,effort:'High',scope:'conversation',provider:'Anthropic Vertex'})).rejects.toThrow('일치');
  await click(20,'select-pair',{model,effort:'High',scope:'conversation',provider:echoed});
  seen=await invoke({operation:'observe',taskId});
  expect((await report(true)).conversationContext).toMatchObject({previousModel:oldModel,model,effort:'high',appliesFrom:'next-request'});
  expect(clicks).toEqual([10,20]);
});

// Owner decision 2026-12-15: AgentsToZ must change Hermes's effort itself. Hermes v0.22 has separate Model and Effort pop-ups under
// the composer and sends the pick to that session (config.set with session_id); the effort selector is no longer refused.
test('Hermes: a delegated effort change uses the separate effort selector of the named conversation',async()=>{
  const app='com.nousresearch.hermes',conversation='Reverse word reef',model='claude-opus-5-5';
  const host=new ComputerUseEffort(()=>1000000,true);
  let seq=0,level='max',open=false;const clicks:number[]=[];
  const call=async(body:any)=>{
    if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'application',application:{bundleId:app}},owner:'agent'}]};
    if(body.operation==='scope-observe')return {success:true,observationId:'hermes_'+(++seq),observation:{foreground:{bundleId:app}},image:{data:'AAAA'}};
    if(body.operation==='scope-click'){clicks.push(body.x);open=body.x===10;if(!open)level='medium';
      return {success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}};}
    throw Error('Unexpected native input');
  };
  const invoke=(args:any):Promise<any>=>host.agent('caller',computerUseEffortMcpRequest(args),call);
  const taskId='hermes_effort';
  let seen=await invoke({operation:'boundary',requestId:taskId,phase:'implementation',context:'구현',bundleId:app,conversation,
    selection:{model,modelId:model,effort:'medium',provider:'Anthropic Account'}});
  expect(seen.guidance).toContain('select-effort');
  // v4440 live: Hermes refuses picks mid-reply and loads a model's remembered effort with the model.
  expect(seen.guidance).toContain('Model option update failed');
  expect(seen.guidance).toContain('remembered effort');
  const report=(finish=false)=>invoke({operation:'report',taskId,conversation,observationId:seen.observationId,model,effort:level,
    provider:'Anthropic Account',composerEmpty:true,pickerOpen:open,finish});
  expect((await report()).task.state).not.toBe('held');
  const click=(x:number,selectionAction:string,option?:object)=>invoke({operation:'action',taskId,selectionAction,...(option?{option}:{}),
    action:{operation:'click',requestId:'hermes_click_'+seq,observationId:seen.observationId,displayId:'display_fixture',x,y:10,button:'left',clickCount:1}});
  await click(10,'open-picker');
  seen=await invoke({operation:'observe',taskId});await report();
  // The wrong level or another provider is still refused at the click.
  await expect(click(20,'select-effort',{effort:'High',scope:'conversation',provider:'Anthropic Account'})).rejects.toThrow('일치');
  await expect(click(20,'select-effort',{effort:'Medium',scope:'conversation',provider:'OpenRouter'})).rejects.toThrow('일치');
  await click(20,'select-effort',{effort:'Medium',scope:'conversation',provider:'Anthropic Account'});
  seen=await invoke({operation:'observe',taskId});
  expect((await report(true)).conversationContext).toMatchObject({model,effort:'medium',appliesFrom:'next-request'});
  expect(clicks).toEqual([10,20]);
});

// Paseo's composer shows the provider only as an icon (2026-12-12: every Paseo selection was held provider-unconfirmed). The local
// daemon names the provider of the one agent with the conversation's title; its id and label are the same provider.
test('a Paseo selection confirms its provider from the local daemon by exact title; unread or another vendor is held visibly',async()=>{
  const {paseoProviderMatches}=await import('../src/computerUseEffortDesktopSelection');
  expect(['claude','Claude','Claude Code'].every(label=>paseoProviderMatches('claude',label))).toBe(true);
  expect(paseoProviderMatches('codex','OpenAI Codex')).toBe(true);
  expect(paseoProviderMatches('claude','codex')).toBe(false);
  expect(paseoProviderMatches(undefined,'Claude')).toBe(false);
  expect(paseoProviderMatches('claude','')).toBe(false);
  const bundleId='sh.paseo.desktop',conversation='Aside·Ego Lite 브라우저 벤치마크';
  const run=async(named:string|null|'throws',selectionProvider='Claude')=>{
    const host=new ComputerUseEffort(()=>1000000,true);
    const asked:string[]=[];
    host.setPaseoProvider(async title=>{asked.push(title);if(named==='throws')throw Error('down');return named;});
    let seq=0;
    const call=async(body:any)=>{
      if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'application',application:{bundleId}},owner:'agent'}]};
      if(body.operation==='scope-observe')return {success:true,observationId:'external_'+(++seq),observation:{foreground:{bundleId}},image:{data:'AAAA'}};
      throw Error('Unexpected native input');
    };
    const invoke=(args:any):Promise<any>=>host.agent('caller',args,call);
    const seen=await invoke(computerUseEffortMcpRequest({operation:'boundary',requestId:'paseo_pair',phase:'implementation',context:'구현',bundleId,conversation,
      selection:{model:'Opus 5.5',modelId:'claude-opus-5-5',effort:'high',provider:selectionProvider}}));
    const report=await invoke({operation:'effort-report',taskId:'paseo_pair',conversation,observationId:seen.observationId,
      model:'Opus 5.5',effort:'medium',composerEmpty:true,pickerOpen:false,finish:false});
    return {report,asked,attention:host.attention()};
  };
  const confirmed=await run('claude');
  expect(confirmed.asked).toEqual([conversation]);
  expect(confirmed.report.task).toMatchObject({state:'observing',report:{provider:'claude'}});
  expect(confirmed.report.task.reason).toBeUndefined();
  for(const named of [null,'throws'] as const){
    const held=await run(named);
    expect(held.report.task).toMatchObject({state:'held',reason:'provider-unconfirmed'});
    expect(held.report.guidance).toContain('공급사를 확인하지 못해');
    expect(held.attention.map((a:any)=>a.code)).toEqual(['provider-unconfirmed']);
  }
  const other=await run('codex');
  expect(other.report.task).toMatchObject({state:'held',reason:'provider-unconfirmed'});
});

// Real run 2026-12-13 (v4325, 1호): a host job for Codex Desktop carried no task.selection (effort only). The helper named
// selectionAction open-picker on its click, as the tool asks for each selection click, and was refused four times with the
// bare 「에포트 조작 요청을 확인하세요」, then held unsupported-picker. A step that cannot change the model is now dropped; a model
// or pair step is refused with the reason.
test('an effort-only job accepts the picker steps that cannot change the model and names why a model step is refused',async()=>{
 const f=fixture();let seen=await f.begin();expect(seen.task.selection).toBeUndefined();await f.report('phase_0001',seen);
 const step=(selectionAction:string,x:number,option?:Record<string,string>)=>f.send({operation:'effort-action',taskId:'phase_0001',selectionAction,...(option?{option}:{}),
   action:{operation:'click',requestId:'step_'+selectionAction+'_'+x,observationId:seen.observationId,displayId:'display_fixture',x,y:10,button:'left',clickCount:1,axOnly:true}});
 await expect(step('select-model',10)).rejects.toThrow('에포트만 바꿉니다');
 await expect(step('select-pair',10)).rejects.toThrow('에포트만 바꿉니다');
 await expect(step('select-effort',20,{model:'other-model',effort:'high'})).rejects.toThrow('에포트만 바꿉니다');
 // Real run 2026-12-14 (v4411): the pair guidance's scope and provider on an effort-only pick were refused without saying so.
 await expect(step('select-effort',21,{effort:'high',scope:'conversation',provider:'anthropic'})).rejects.toThrow('effort 하나만');
 expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(0);
 await step('open-picker',10);
 seen=await f.send({operation:'effort-observe',taskId:'phase_0001'});await f.report('phase_0001',{...seen},false,{pickerOpen:true});
 await step('select-effort',20,{effort:'high'});
 seen=await f.send({operation:'effort-observe',taskId:'phase_0001'});expect(f.selection).toBe('high');
 expect((await f.report('phase_0001',seen,true)).task.state).toBe('screen-observed');
 expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(2);
});
test('a stale observation sends the helper back to observe instead of ending the phase',async()=>{
 // 2026-12-13 (v4327 real run): a click 23 s after its observation was refused by Control as stale and the job ended.
 const f=fixture();let seen=await f.begin();await f.report('phase_0001',seen);
 f.advance(14000);
 await expect(f.click('phase_0001',seen,10)).rejects.toThrow('관찰 시간이 지나');
 expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(0);
 seen=await f.send({operation:'effort-observe',taskId:'phase_0001'});await f.report('phase_0001',seen);
 await f.click('phase_0001',seen,10);seen=await f.send({operation:'effort-observe',taskId:'phase_0001'});await f.report('phase_0001',seen,false,{pickerOpen:true});
 await f.click('phase_0001',seen,20);seen=await f.send({operation:'effort-observe',taskId:'phase_0001'});
 expect((await f.report('phase_0001',seen,true)).task.state).toBe('screen-observed');expect(f.selection).toBe('high');

 // Control's own stale refusal (nothing sent): back to observing, a few times only, then the phase holds as before.
 let now=1000000,stale=0;const host=new ComputerUseEffort(()=>now,true),calls:any[]=[];
 const call=async(body:any):Promise<any>=>{calls.push(body);
  if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'desktop'},owner:'agent'}]};
  if(body.operation==='scope-observe')return {success:true,epoch:1,observationId:'observation_'+calls.length,observation:{foreground:{bundleId},applications:[{id:'target_app',bundleId}]},image:{data:'AAAA',mediaType:'image/jpeg',width:100,height:100}};
  if(body.operation==='scope-click'){stale++;throw Object.assign(Error('대상을 새로 관찰하세요.'),{notDispatched:true,staleObservation:true});}
  throw Error('unexpected '+body.operation);
 };
 const send=(body:any)=>host.agent(connectionId,body,call);
 let view=await send({operation:'effort-boundary',requestId:'phase_stale',phase:'planning',context:'설계',...target});
 const press=async()=>{
  await send({operation:'effort-report',taskId:'phase_stale',observationId:view.observationId,conversation:'테스트 대화',model:'same-model',effort:'medium',composerEmpty:true,pickerOpen:false,finish:false});
  return send({operation:'effort-action',taskId:'phase_stale',action:{operation:'click',requestId:'stale_click_'+stale,observationId:view.observationId,displayId:'display_fixture',x:10,y:10,button:'left',clickCount:1,axOnly:true}});
 };
 for(let i=0;i<3;i++){
  await expect(press()).rejects.toThrow('관찰 시간이 지나');
  const receipt=await send({operation:'effort-receipt',taskId:'phase_stale'});expect(receipt.task).toMatchObject({state:'observing',actions:0});expect(receipt.native).toBeUndefined();
  view=await send({operation:'effort-observe',taskId:'phase_stale'});
 }
 await expect(press()).rejects.toThrow('대상을 새로 관찰하세요');
 expect((await send({operation:'effort-receipt',taskId:'phase_stale'})).task).toMatchObject({state:'held',reason:'observation-stale',actions:0});
 expect(stale).toBe(4);
});
test('a moved-target receipt replays through a fresh observation and a confirmed picker result',async()=>{
 const f=fixture(),id='phase_move_replay';let seen=await f.begin(id);
 await f.report(id,seen);f.refuseMovedClickOnce();
 await expect(f.click(id,seen,10)).rejects.toThrow('target-changed (1회)');
 expect(f.host.attention()).toEqual([]);
 seen=await f.send({operation:'effort-observe',taskId:id});await f.report(id,seen);
 await f.click(id,seen,10);
 seen=await f.send({operation:'effort-observe',taskId:id});await f.report(id,seen);
 await f.click(id,seen,20);
 seen=await f.send({operation:'effort-observe',taskId:id});
 const done=await f.report(id,seen,true);
 expect(done.task).toMatchObject({state:'screen-observed',actions:2,movedRefusals:['target-changed']});
 expect(done.conversationContext.effort).toBe('high');
 expect(f.host.attention()).toEqual([]);
});

test('a click Control refused because the screen moved goes back to observing, not held',async()=>{
 // 2026-12-13 19:08 (v4343 real run): one open-picker click came back refused `target-changed` (nothing sent) and held the job;
 // the same click on a fresh observation opened the picker. A few such refusals observe again; then, and for other reasons, hold.
 let now=1000000,clicks=0;const host=new ComputerUseEffort(()=>now,true),calls:any[]=[];let reason='target-changed';
 const call=async(body:any):Promise<any>=>{calls.push(body);
  if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'desktop'},owner:'agent'}]};
  if(body.operation==='scope-observe')return {success:true,epoch:1,observationId:'observation_'+calls.length,observation:{foreground:{bundleId},applications:[{id:'target_app',bundleId}]},image:{data:'AAAA',mediaType:'image/jpeg',width:100,height:100}};
  if(body.operation==='scope-click'){clicks++;return {success:true,receipt:{requestId:body.requestId,state:'refused',guardReason:reason}};}
  throw Error('unexpected '+body.operation);
 };
 const send=(body:any)=>host.agent(connectionId,body,call);
 let view=await send({operation:'effort-boundary',requestId:'phase_moved',phase:'planning',context:'설계',...target});
 const press=async()=>{
  await send({operation:'effort-report',taskId:'phase_moved',observationId:view.observationId,conversation:'테스트 대화',model:'same-model',effort:'medium',composerEmpty:true,pickerOpen:false,finish:false});
  return send({operation:'effort-action',taskId:'phase_moved',action:{operation:'click',requestId:'moved_click_'+clicks,observationId:view.observationId,displayId:'display_fixture',x:10,y:10,button:'left',clickCount:1,axOnly:true}});
 };
 for(let i=0;i<3;i++){
  await expect(press()).rejects.toThrow(`target-changed (${i+1}회)`);
  const receipt=await send({operation:'effort-receipt',taskId:'phase_moved'});
  expect(receipt.task).toMatchObject({state:'observing',actions:0,movedRefusals:Array(i+1).fill('target-changed')});
  expect(receipt.native).toBeUndefined();
  view=await send({operation:'effort-observe',taskId:'phase_moved'});
 }
 const held=await press();
 expect(held.task).toMatchObject({state:'held',reason:'native-refused',refusal:'target-changed'});expect(clicks).toBe(4);
 expect(host.attention()).toMatchObject([{guard:{reason:'target-changed',attempts:4}}]);

 // Any other refusal holds at once, as before.
 now+=1;reason='protected-target';clicks=0;const other=new ComputerUseEffort(()=>now,true);
 const sendOther=(body:any)=>other.agent(connectionId,body,call);
 view=await sendOther({operation:'effort-boundary',requestId:'phase_other',phase:'planning',context:'설계',...target});
 await sendOther({operation:'effort-report',taskId:'phase_other',observationId:view.observationId,conversation:'테스트 대화',model:'same-model',effort:'medium',composerEmpty:true,pickerOpen:false,finish:false});
 const once=await sendOther({operation:'effort-action',taskId:'phase_other',action:{operation:'click',requestId:'other_click_0',observationId:view.observationId,displayId:'display_fixture',x:10,y:10,button:'left',clickCount:1,axOnly:true}});
 expect(once.task).toMatchObject({state:'held',reason:'native-refused'});expect(clicks).toBe(1);
});
test('a whole-Mac capture refused while an app starts or quits is read again, not held',async()=>{
 // 2026-12-13 (v4331 real run): one scope-app-unverifiable capture held the helper's job before anything was pressed.
 const f=fixture(),seen=await f.begin();await f.report('phase_0001',seen);let reads=0;
 const fresh=await f.host.agent(connectionId,{operation:'effort-observe',taskId:'phase_0001'},async body=>{
  if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'desktop'},owner:'agent'}]};
  if(body.elements)return {success:true,observation:{elements:[]}};if(++reads<2)throw Error('화면을 읽지 못했습니다: scope-app-unverifiable');
  return {...seen,observationId:'fresh_after_app_change'};
 });
 expect(reads).toBe(2);expect(fresh.observationId).toBe('fresh_after_app_change');expect(fresh.task.state).toBe('observing');
 let again=0;
 await expect(f.host.agent(connectionId,{operation:'effort-observe',taskId:'phase_0001'},async body=>{
  if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'desktop'},owner:'agent'}]};
  if(body.elements)return {success:true,observation:{elements:[]}};again++;throw Error('화면을 읽지 못했습니다: scope-app-unverifiable');
 })).rejects.toThrow('scope-app-unverifiable');
 expect(again).toBe(3);expect((await f.send({operation:'effort-receipt',taskId:'phase_0001'})).task).toMatchObject({state:'held',reason:'observation-unavailable'});
});

test('the Claude Desktop picker label 「모델: Opus 5.5 높음」 is offered first even behind a long sidebar',async()=>{
 // 2026-12-14 (v4377 real run): Claude Desktop names its composer picker 「모델: Opus 5.5 높음」. The parser knew only English
 // effort words and no 「모델:」 prefix, and only Codex got the narrowed re-read, so accessibleLabels held sidebar pop-ups only.
 const f=fixture();
 const popups=[...Array.from({length:260},(_,i)=>({role:'popup',name:`Session ${i} 추가 옵션`})),{role:'popup',name:'모델: Opus 5.5 높음'}];
 const call=async(b:any)=>b.operation==='scope-observe'&&b.elements
   ?{success:true,observation:{elements:typeof b.find==='string'?popups.filter(e=>e.name.toLowerCase().includes(b.find.toLowerCase())):popups.slice(0,250)}}
   :f.call(b);
 const seen=await f.host.agent(connectionId,{operation:'effort-boundary',requestId:'phase_cdlabel',phase:'planning',context:'설계',...target},call);
 expect(seen.accessibleLabels[0]).toBe('모델: Opus 5.5 높음');
 await expect(f.report('phase_cdlabel',seen)).rejects.toThrow('Opus 5.5 높음');
 const ok=await f.report('phase_cdlabel',seen,false,{model:'Opus 5.5',effort:'high'});
 expect(ok.task.report).toMatchObject({model:'Opus 5.5',effort:'high'});
});

test('an unverified click is told to try the real pointer once; pointer:true reaches Control, never with axOnly (v4391 Paseo)',async()=>{
 const f=fixture();let seen=await f.begin();await f.report('phase_0001',seen);
 const act=(x:number,extra:Record<string,unknown>)=>f.send({operation:'effort-action',taskId:'phase_0001',action:{operation:'click',requestId:'action_ptr_'+x+'_'+Object.keys(extra).join(''),observationId:seen.observationId,displayId:'display_fixture',x,y:10,button:'left',clickCount:1,...extra}});
 // axOnly and pointer together: refused before anything is sent.
 await expect(act(10,{axOnly:true,pointer:true})).rejects.toThrow();
 expect(f.calls.filter(c=>c.operation==='scope-click')).toHaveLength(0);
 // An Accessibility press that came back dispatched-unverified: the answer names pointer:true.
 const first=await act(10,{});expect(first.receipt.state).toBe('dispatched-unverified');expect(first.guidance).toContain('pointer:true');
 seen=await f.send({operation:'effort-observe',taskId:'phase_0001'});await f.report('phase_0001',seen);
 // The pointer click is forwarded as such, and its own answer does not suggest it again.
 const second=await act(20,{pointer:true});
 expect(f.calls.filter(c=>c.operation==='scope-click').at(-1)).toMatchObject({pointer:true,x:20});
 expect(second.guidance??'').not.toContain('pointer:true');
});

test('Paseo effort guidance asks for the real pointer on its composer pickers',()=>{
 expect(desktopSelectionGuide('sh.paseo.desktop')).toContain('pointer:true');
 expect(desktopSelectionGuide('com.openai.codex')).not.toContain('pointer:true');
});

test('the effort tool schema carries pointer on an action',()=>{
 expect((COMPUTER_USE_EFFORT_MCP_TOOL.inputSchema.properties.action.properties as Record<string,unknown>).pointer).toEqual({type:'boolean'});
});

test('Orca\'s picker label 「Model Haiku 5.5 · High, Effort High」 reads as Haiku 5.5 · high (v4399)',async()=>{
 // 2026-12-14 (v4399 real run, Orca structured chat): High was selected and shown, but the finishing report was refused.
 const f=fixture();
 const popups=[{role:'popup',name:'Model Haiku 5.5 · High, Effort High'},{role:'popup',name:'Bot options'}];
 const call=async(b:any)=>b.operation==='scope-observe'&&b.elements
   ?{success:true,observation:{elements:typeof b.find==='string'?popups.filter(e=>e.name.toLowerCase().includes(b.find.toLowerCase())):popups}}
   :f.call(b);
 const seen=await f.host.agent(connectionId,{operation:'effort-boundary',requestId:'phase_orcalabel',phase:'planning',context:'설계',...target},call);
 expect(seen.accessibleLabels).toContain('Model Haiku 5.5 · High, Effort High');
 await expect(f.report('phase_orcalabel',seen,false,{model:'Haiku 5.5',effort:'medium'})).rejects.toThrow('「Haiku 5.5 High」');
 const ok=await f.report('phase_orcalabel',seen,false,{model:'Haiku 5.5',effort:'high'});
 expect(ok.task.report).toMatchObject({model:'Haiku 5.5',effort:'high'});
});
test('Antigravity\'s picker label 「Select model, current: Gemini 4 Neon High」 reads as Gemini 4 Neon · high (v4396)',async()=>{
 // 2026-12-14 (v4396 real run): the prefix stayed in the model, so every honest report was refused.
 const f=fixture();
 const popups=[{role:'popup',name:'Select model, current: Gemini 4 Neon High'},{role:'popup',name:'Agent permissions preset selector, current: Request Review'}];
 const call=async(b:any)=>b.operation==='scope-observe'&&b.elements
   ?{success:true,observation:{elements:typeof b.find==='string'?popups.filter(e=>e.name.toLowerCase().includes(b.find.toLowerCase())):popups}}
   :f.call(b);
 const seen=await f.host.agent(connectionId,{operation:'effort-boundary',requestId:'phase_agylabel',phase:'planning',context:'설계',...target},call);
 expect(seen.accessibleLabels).toContain('Select model, current: Gemini 4 Neon High');
 await expect(f.report('phase_agylabel',seen,false,{model:'Gemini 4 Neon',effort:'medium'})).rejects.toThrow('「Gemini 4 Neon High」');
 const ok=await f.report('phase_agylabel',seen,false,{model:'Gemini 4 Neon',effort:'high'});
 expect(ok.task.report).toMatchObject({model:'Gemini 4 Neon',effort:'high'});
});

test('only the local settings panel can release one of seven pauses, keeping the switch, other apps and scopes intact',async()=>{
 const recovery=new ComputerUseRecovery(':memory:');
 const channel={available:true,dispose(){},request:async()=>{throw Error('resume must not use Control');}};
 const manual=[{...target,at:1},{...target,bundleId:'com.openai.codex',at:2},...[3,4,5].map(at=>({bundleId,conversation:'세션 '+at,at}))];
 const scope=[6,7].map(at=>({bundleId,conversation:'세션 '+at,at}));
 const kept=computerUseEffortStopsMemory(manual),fenced=computerUseEffortStopsMemory(scope);
 const make=()=>new ComputerUseRuntime(channel,recovery,{platform:'darwin',effortStops:kept,effortScopeStops:fenced});
 const runtime=make(),agent=(body:any)=>runtime.agent('1'.repeat(64),'fixture',body);
 const status=async(r:ComputerUseRuntime)=>(await r.manage({operation:'effort-status'})) as any;
 let scopeId='';
 try{
  const initial=await status(runtime),first=initial.stoppedTargets[0];
  expect(initial.stoppedTargets).toHaveLength(7);
  expect(first.stopId).toMatch(/^[0-9a-f]{32}$/);
  expect((await status(runtime)).stoppedTargets).toEqual(initial.stoppedTargets);
  const resume={operation:'effort-resume',stopId:first.stopId,expectedRevision:initial.automatic.revision};
  const mcp=JSON.stringify(await agent({operation:'effort-status'}));
  expect(mcp).not.toContain(first.stopId);expect(mcp).not.toContain(target.conversation);
  await expect(agent(resume)).rejects.toThrow();
  await expect(runtime.manage({...resume,expectedRevision:1})).rejects.toThrow('바뀌');
  await expect(runtime.manage({...resume,conversation:target.conversation})).rejects.toThrow('확인');
  await expect(runtime.manage({...resume,stopId:''})).rejects.toThrow('확인');
  expect(kept.saved()).toEqual(manual);
  expect<unknown>(await runtime.manage(resume)).toEqual({success:true,resumed:true});
  await expect(runtime.manage(resume)).rejects.toThrow('바뀌');
  expect(kept.saved()).toEqual(manual.slice(1));expect(fenced.saved()).toEqual(scope);
  const after=await status(runtime);
  expect(after.automatic).toEqual(initial.automatic);
  expect(after.stoppedTargets).toEqual(initial.stoppedTargets.slice(1));
  scopeId=after.stoppedTargets.at(-1).stopId;
 }finally{runtime.dispose();}
 const restarted=make();
 try{
  const scopeRow=(await status(restarted)).stoppedTargets.at(-1);
  expect(scopeRow.cause).toBe('restored');
  await expect(restarted.manage({operation:'effort-resume',expectedRevision:0,stopId:scopeId})).rejects.toThrow('바뀌');
  expect<unknown>(await restarted.manage({operation:'effort-resume',expectedRevision:0,stopId:scopeRow.stopId})).toEqual({success:true,resumed:true});
  expect(fenced.saved()).toEqual(scope.slice(0,1));expect(kept.saved()).toEqual(manual.slice(1));
 }finally{restarted.dispose();recovery.close();}
});

test('targeted resume rechecks the new baseline, keeps receipts and rejects old pause IDs even in the same millisecond',async()=>{
 const f=fixture();
 const initial=await f.begin();
 await f.report('phase_0001',initial);
 await f.click('phase_0001',initial,20);
 const closed=await f.send({operation:'effort-observe',taskId:'phase_0001'});
 expect((await f.report('phase_0001',closed,true)).task.state).toBe('screen-observed');
 const changed=await f.begin('phase_0002');
 expect((await f.report('phase_0002',changed,false,{effort:'low'})).task.reason).toBe('manual-change');
 const first=f.host.managementStops()[0]!;
 const calls=f.calls.length;
 expect(f.host.resumeStoppedTarget(first.stopId,0)).toEqual({resumed:true});
 expect(f.host.list()[0]).toMatchObject({enabled:true});
 expect(f.host.list()[0]?.last).toBeUndefined();
 expect((await f.begin('phase_0002')).task.state).toBe('held');
 await expect(f.send({operation:'effort-hold',taskId:'phase_0002',reason:'manual-change'})).rejects.toThrow('종료');
 expect(f.calls).toHaveLength(calls);
 const fresh=await f.begin('phase_0003');
 expect((await f.report('phase_0003',fresh,false,{effort:'low'})).task.state).toBe('observing');
 await f.send({operation:'effort-hold',taskId:'phase_0003',reason:'manual-change'});
 const second=f.host.managementStops()[0]!;
 expect(second.at).toBe(first.at);expect(second.stopId).not.toBe(first.stopId);
 expect(()=>f.host.resumeStoppedTarget(first.stopId,0)).toThrow('바뀌');
 expect(f.host.managementStops()).toEqual([second]);
});

test('targeted resume never removes an unresolved input or an unreadable, changed, or unwritable stop record',async()=>{
 const pending=fixture(),seen=await pending.begin();await pending.report('phase_0001',seen);
 await pending.click('phase_0001',seen,10);
 const held=await pending.send({operation:'effort-hold',taskId:'phase_0001',reason:'manual-change'});
 expect(held.task.state).toBe('unknown');
 const stop=pending.host.managementStops()[0]!;
 expect(()=>pending.host.resumeStoppedTarget(stop.stopId,0)).toThrow('결과');
 expect(pending.host.managementStops()).toEqual([stop]);
 const old={...target,at:11},other={bundleId,conversation:'개인 대화',at:15};
 for(const cause of ['read','changed','write']){
  let loaded=false,writes=0;
  const f=fixture({read:()=>({stops:loaded&&cause==='changed'?[old,other]:[old],unreadable:loaded&&cause==='read'}),
   write:()=>{writes++;throw Error('private file detail');}});
  loaded=true;
  const before=f.host.managementStops();
  expect(()=>f.host.resumeStoppedTarget(before[0]!.stopId,0)).toThrow('재개하지 않았습니다');
  expect(writes).toBe(cause==='write'?1:0);
  expect(f.host.managementStops()).toEqual(before);
  await expect(f.begin()).rejects.toThrow('직접 바꾼');
 }
});

test('a manual pause cannot silently clear a second scope pause for the same conversation',async()=>{
 const manual=computerUseEffortStopsMemory([{...target,at:9}]),scope=computerUseEffortStopsMemory([{...target,at:10}]);
 const f=fixture(manual);f.host.setScopeStopsStore(scope);
 const first=f.host.managementStops()[0]!;
 expect(first.alsoFenced).toBe(true);
 expect(f.host.resumeStoppedTarget(first.stopId,0)).toEqual({resumed:false});
 expect(manual.saved()).toEqual([]);expect(scope.saved()).toHaveLength(1);
 const second=f.host.managementStops()[0]!;
 expect(second.reason).toBe('scope-changed');expect(second.stopId).not.toBe(first.stopId);
 expect(await f.begin()).toMatchObject({skipped:'scope-changed'});expect(f.calls).toEqual([]);
 expect(f.host.resumeStoppedTarget(second.stopId,0)).toEqual({resumed:true});
 expect((await f.begin()).task.state).toBe('observing');
});
