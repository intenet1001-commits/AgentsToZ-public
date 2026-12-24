import {expect,test} from 'bun:test';
import {ComputerUseEffort} from '../src/computerUseEffort';
import type {EffortHelperJobView} from '../src/computerUseEffortHelper';
import type {ComputerCallerHost} from '../src/computerUseCallerHost';
import type {EffortScopeFenceHost} from '../src/computerUseEffort';
import type {ScopeFenceSnapshot} from '../src/effortScopeFence';
import {desktopPickerNeedsSessionOnlyLabel} from '../src/computerUseEffortDesktopSelection';
import {computerUseEffortStopsMemory} from '../src/computerUseEffortSwitch';

// 「자동 변경 범위」 (owner decision 2026-12-05): with the Mac's model switch off the scope is 「에포트만」 — a model choice the AI
// sends is dropped and only its effort is changed. With the switch on (「모델+에포트」) nothing changes from before.
const claudeApp='com.anthropic.claudefordesktop',grant='a'.repeat(64),conversation='범위 대화';
const insideClaude:ComputerCallerHost={state:'known',bundleIds:[claudeApp]};
const agentsToZ:ComputerCallerHost={state:'known',bundleIds:['com.intenet.agentstozbycs']};
const opus={model:'Claude Opus 5.5',modelId:'claude-opus-5-5',effort:'low',provider:'anthropic'} as const;

function fixture(modelAuto?:()=>boolean,fence?:EffortScopeFenceHost,app=claudeApp,onClick?:(x:number)=>Record<string,any>|void){
 let now=1_000_000,effort='medium',model='Claude Sonnet 5.5',picker=false,sequence=0,front=app,observeFails=false;
 const host=new ComputerUseEffort(()=>now,true,undefined,undefined,undefined,undefined,modelAuto),calls:any[]=[],jobs:EffortHelperJobView[]=[];
 host.setHelper({dispatch:async job=>{jobs.push(job);return 'sent';},unavailable:()=>null});
 if(fence)host.setScopeFence(fence);
 const call=async(body:any):Promise<any>=>{calls.push(body);
  if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'desktop'},owner:'agent'}]};
  if(body.operation==='scope-observe'){if(observeFails)throw Error('현재 화면을 확인하지 못했습니다.');
   return {success:true,epoch:1,observationId:'observation_'+(++sequence),observation:{foreground:{bundleId:front},applications:[{id:'target_app',bundleId:app}]},image:{data:'AAAA',mediaType:'image/jpeg',width:100,height:100}};}
  if(body.operation==='scope-click'){const forced=onClick?.(body.x);if(body.x===10)picker=true;else{effort=body.x===30?'low':'high';picker=false;}return forced??{success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}};}
  return {success:true,receipt:{state:'confirmed',requestId:body.requestId}};
 };
 const send=(connection:string,body:Record<string,unknown>,caller?:ComputerCallerHost)=>host.agent(connection,body,call,caller);
 const report=(connection:string,taskId:string,seen:any,finish=false,extra:Record<string,unknown>={})=>send(connection,{operation:'effort-report',taskId,observationId:seen.observationId,
   conversation,model,effort,composerEmpty:true,pickerOpen:picker,finish,provider:'anthropic',...extra},connection==='helper_1'?agentsToZ:undefined);
 const click=(connection:string,taskId:string,seen:any,x:number,extra:Record<string,unknown>={})=>send(connection,{operation:'effort-action',taskId,
   action:{operation:'click',requestId:'action_'+sequence+'_'+x,observationId:seen.observationId,displayId:'display_fixture',x,y:10,button:'left',clickCount:1,axOnly:true},...extra},connection==='helper_1'?agentsToZ:undefined);
 const clicks=()=>calls.filter(c=>c.operation==='scope-click').length;
 return {host,calls,jobs,send,report,click,clicks,advance:(ms:number)=>now+=ms,get effort(){return effort;},set effort(v:string){effort=v;},
  set front(v:string){front=v;},set observeFails(v:boolean){observeFails=v;}};
}
const boundary=(extra:Record<string,unknown>,requestId='scope_phase_1')=>({operation:'effort-boundary',requestId,phase:'implementation',context:'구현',bundleId:claudeApp,conversation,...extra});

test('「에포트만」 keeps the model: a selection becomes its effort alone and the result says modelSkipped',async()=>{
 const f=fixture(()=>false);
 let seen=await f.send('controller_1',boundary({selection:opus}));
 expect(seen).toMatchObject({modelSkipped:'scope-effort-only',task:{requested:'low',state:'observing'}});
 expect(seen.task.selection).toBeUndefined();
 await f.report('controller_1','scope_phase_1',seen);
 await f.click('controller_1','scope_phase_1',seen,10);seen=await f.send('controller_1',{operation:'effort-observe',taskId:'scope_phase_1'});
 await f.report('controller_1','scope_phase_1',seen);
 await f.click('controller_1','scope_phase_1',seen,30);seen=await f.send('controller_1',{operation:'effort-observe',taskId:'scope_phase_1'});
 const done=await f.report('controller_1','scope_phase_1',seen,true);
 expect(done.task.state).toBe('screen-observed');
 expect(done.conversationContext).toMatchObject({model:'Claude Sonnet 5.5',previousEffort:'medium',effort:'low'});
 expect(done.conversationContext.previousModel).toBeUndefined();
 // The same request again is the same task (the fingerprint is the request as sent), still marked.
 expect(await f.send('controller_1',boundary({selection:opus}))).toMatchObject({modelSkipped:'scope-effort-only'});
});

// Review E-14: status does not offer a model choice the boundary would drop, and the direct path says so in words.
test('under 「에포트만」 status offers no automatic model and a direct boundary says only the effort changes',async()=>{
 // A host that can bind Claude Desktop turns, so automaticModel would otherwise be offered.
 const support=(modelAuto:()=>boolean)=>new ComputerUseEffort(()=>1,true,undefined,undefined,(async()=>null) as any,undefined,modelAuto)
  .agent('controller_1',{operation:'effort-status'},async()=>({success:true}));
 const off=await support(()=>false),on=await support(()=>true);
 expect(off.selectionSupport.filter((app:any)=>app.automaticModel)).toEqual([]);
 expect(off.guidance).toContain('「에포트만」');
 expect(on.selectionSupport.filter((app:any)=>app.automaticModel).map((app:any)=>app.bundleId)).toEqual([claudeApp]);
 expect(on.guidance).not.toContain('「에포트만」');
 const f=fixture(()=>false);
 const seen=await f.send('controller_1',boundary({automaticModel:true}));
 expect(seen.modelSkipped).toBe('scope-effort-only');
 expect(seen.guidance).toEndWith('켜 달라고 요청하지 마세요.');
 expect(seen.guidance).toContain('모델은 그대로 두고 에포트만 바꿉니다');
 // With the model switch on, the direct path is as before.
 expect((await fixture(()=>true).send('controller_1',boundary({}))).guidance).not.toContain('「에포트만」');
});

test('「모델+에포트」 and a host without the switch keep the selection as before',async()=>{
 for(const modelAuto of [()=>true,undefined]){
  const f=fixture(modelAuto);
  const seen=await f.send('controller_1',boundary({selection:opus}));
  expect(seen.modelSkipped).toBeUndefined();
  expect(seen.task.selection).toEqual(opus);
 }
});

test('「에포트만」 never raises automatic effort above high and an unreadable switch counts as off',async()=>{
 const f=fixture(()=>{throw Error('unreadable');});
 const out=await f.send('controller_1',boundary({selection:{...opus,effort:'max'}}));
 expect(out).toMatchObject({success:true,skipped:'scope-effort-only',modelSkipped:'scope-effort-only'});
 expect(f.calls).toEqual([]);
 const auto=await f.send('controller_1',boundary({automaticModel:true},'scope_phase_2'));
 expect(auto).toMatchObject({modelSkipped:'scope-effort-only',task:{state:'observing'}});
 expect(auto.task.selection).toBeUndefined();
});

test('a helper job from an AI inside the app keeps only the effort',async()=>{
 const f=fixture(()=>false);
 const asked=await f.send('asker_1',boundary({selection:opus}),insideClaude);
 expect(asked).toMatchObject({modelSkipped:'scope-effort-only',helperJob:{requested:'low'}});
 expect(asked.helperJob.selection).toBeUndefined();
 expect(asked.guidance).toContain('「에포트만」');
 expect(f.jobs.at(-1)?.selection).toBeUndefined();
});

test('a job queued under 「모델+에포트」 and claimed after the scope narrowed keeps only its effort; above high it is cancelled',async()=>{
 for(const [effort,expected] of [['high','claimed'],['max','cancelled']] as const){
  let on=true;
  const f=fixture(()=>on);
  const asked=await f.send('asker_1',boundary({selection:{...opus,effort}}),insideClaude);
  expect(asked.helperJob.selection).toEqual({...opus,effort});
  on=false;
  const claimed=await f.send('helper_1',{operation:'effort-claim',jobId:asked.helperJob.jobId},agentsToZ);
  if(expected==='cancelled'){
   expect(claimed.helperJob).toMatchObject({state:'cancelled',reason:'scope-effort-only'});
   expect(f.clicks()).toBe(0);
   continue;
  }
  expect(claimed.helperJob.selection).toBeUndefined();
  expect(claimed).toMatchObject({modelSkipped:'scope-effort-only',task:{requested:'high',state:'observing'}});
  expect(claimed.task.selection).toBeUndefined();
 }
});

test('a model click under a selection made before the scope narrowed is refused and nothing is clicked',async()=>{
 let on=true;
 const f=fixture(()=>on);
 let seen=await f.send('controller_1',boundary({selection:opus}));
 expect(seen.task.selection).toEqual(opus);
 await f.report('controller_1','scope_phase_1',seen);
 await f.click('controller_1','scope_phase_1',seen,10,{selectionAction:'open-picker'});
 seen=await f.send('controller_1',{operation:'effort-observe',taskId:'scope_phase_1'});
 await f.report('controller_1','scope_phase_1',seen);
 on=false;
 const before=f.clicks();
 await expect(f.click('controller_1','scope_phase_1',seen,20,{selectionAction:'select-pair',
   option:{model:opus.model,effort:'Low',scope:'conversation',provider:'anthropic',scopeLabel:'This session only'}})).rejects.toThrow('「에포트만」');
 expect(f.clicks()).toBe(before);
});

// 「범위 울타리」 wiring (design §13.1): read before a phase's first input and after it ends; once more at the next boundary.
function fakeFence(){
 const files:Record<string,string>={'~/.claude/settings.json':'a','~/.codex/config.toml':'b'};let unreadable=false;const reads:string[]=[];
 const host:EffortScopeFenceHost={take:({bundleId})=>{reads.push(bundleId);
  const snapshot:ScopeFenceSnapshot={takenAt:0,globals:Object.fromEntries(Object.entries(files).map(([k,v])=>[k,{state:'file',size:1,sha256:v}]))};
  return unreadable?{...snapshot,orca:{state:'unreadable',reason:'torn'}}:snapshot;}};
 return {host,files,reads,set unreadable(v:boolean){unreadable=v;}};
}
const lower=(requestId='fence_phase_1',extra:Record<string,unknown>={})=>boundary({phase:'handoff',context:'인계',...extra},requestId);
async function changeToLow(f:ReturnType<typeof fixture>,requestId:string,connection='controller_1',extra:Record<string,unknown>={}){
 let seen=await f.send(connection,lower(requestId,extra));
 await f.report(connection,requestId,seen,false,extra);
 const opened=await f.click(connection,requestId,seen,10);
 if(opened.task?.state==='held')return opened;
 seen=await f.send(connection,{operation:'effort-observe',taskId:requestId});
 await f.report(connection,requestId,seen,false,extra);
 await f.click(connection,requestId,seen,30);seen=await f.send(connection,{operation:'effort-observe',taskId:requestId});
 return f.report(connection,requestId,seen,true,extra);
}

test('a fence that cannot be read before the first input holds the phase and nothing is pressed',async()=>{
 const fence=fakeFence(),f=fixture(()=>false,fence.host);
 fence.unreadable=true;
 const held=await changeToLow(f,'fence_phase_1');
 expect(held.task).toMatchObject({state:'held',reason:'scope-unconfirmed',actions:0});
 expect(held.guidance).toContain('누르지 않았습니다');
 expect(f.clicks()).toBe(0);
 // Readable again: the next phase proceeds; one read before the first input, one after finish.
 fence.unreadable=false;fence.reads.length=0;
 const done=await changeToLow(f,'fence_phase_2');
 expect(done.task.state).toBe('screen-observed');
 expect(fence.reads).toEqual([claudeApp,claudeApp]);
 expect(done.scopeChanged).toBeUndefined();
});

test('a setting nobody asked for that changed during the phase stops that conversation only, until off and on',async()=>{
 const fence=fakeFence(),f=fixture(()=>false,fence.host);
 let seen=await f.send('controller_1',lower('fence_phase_1'));
 await f.report('controller_1','fence_phase_1',seen);
 await f.click('controller_1','fence_phase_1',seen,10);
 fence.files['~/.claude/settings.json']='changed';
 seen=await f.send('controller_1',{operation:'effort-observe',taskId:'fence_phase_1'});
 await f.report('controller_1','fence_phase_1',seen);
 await f.click('controller_1','fence_phase_1',seen,30);seen=await f.send('controller_1',{operation:'effort-observe',taskId:'fence_phase_1'});
 const done=await f.report('controller_1','fence_phase_1',seen,true);
 expect(done.task).toMatchObject({state:'screen-observed',reason:'scope-changed'});
 expect(done.scopeChanged).toEqual({changes:['~/.claude/settings.json']});
 expect(done.guidance).toContain('~/.claude/settings.json');
 expect(f.host.stoppedTargets()).toEqual([expect.objectContaining({bundleId:claudeApp,conversation,reason:'scope-changed',cause:'changed'})]);
 // The same conversation, from this or another connection: nothing more happens and the reason is said.
 const clicks=f.clicks();
 expect(await f.send('controller_1',lower('fence_phase_2'))).toMatchObject({skipped:'scope-changed',changes:['~/.claude/settings.json']});
 expect(await f.send('controller_9',lower('fence_phase_3'))).toMatchObject({skipped:'scope-changed'});
 expect((await f.send('controller_1',{operation:'effort-status'})).scopeChanged).toMatchObject({changes:['~/.claude/settings.json']});
 expect(f.clicks()).toBe(clicks);
 // Another conversation still changes (the fence compares from its own phase's first input).
 const other=await changeToLow(f,'fence_phase_4','controller_2',{conversation:'다른 대화'});
 expect(other.task.state).toBe('screen-observed');
 // The person's switch off → on starts afresh.
 f.host.setAutomatic(false);f.host.setAutomatic(true);
 expect(f.host.stoppedTargets()).toEqual([]);
 expect((await f.send('controller_1',lower('fence_phase_5'))).task.state).toBe('observing');
});

// Review E-7: a global CLI file edited after a desktop app's phase ended (a trust prompt, a plugin install) says nothing
// about that click. Other apps are judged at finish or hold only; the next phase reads afresh before its own first input.
test('after a desktop app finishes, a later global edit is not read back: that app is judged at finish only',async()=>{
 const fence=fakeFence(),f=fixture(()=>false,fence.host);
 const done=await changeToLow(f,'fence_phase_1');
 expect(done.task.state).toBe('screen-observed');
 fence.files['~/.codex/config.toml']='trust-prompt';
 fence.reads.length=0;
 await f.send('controller_1',{operation:'effort-status'});
 const next=await f.send('controller_1',lower('fence_phase_2'));
 expect(next.skipped).toBeUndefined();
 expect(next.task.state).toBe('observing');
 expect(fence.reads).toEqual([]);
 expect(f.host.stoppedTargets()).toEqual([]);
});

// Review E-0: every way a phase ends after its first input reads the fence once — not only finish, a hold and a stop.
test('an unknown click, and an expired phase, are compared by the fence once the receipt settles them',async()=>{
 for(const way of ['unknown','expired'] as const){
  const fence=fakeFence();
  const f=fixture(()=>false,fence.host,claudeApp,()=>{fence.files['~/.claude/settings.json']='changed';
   if(way==='unknown')return {success:true,receipt:{state:'lost',requestId:'other'}};});
  const seen=await f.send('controller_1',lower('receipt_phase_1'));
  await f.report('controller_1','receipt_phase_1',seen);
  expect((await f.click('controller_1','receipt_phase_1',seen,10)).task.state).toBe(way==='unknown'?'unknown':'changing');
  if(way==='expired')f.advance(600_001);
  const settled=await f.send('controller_1',{operation:'effort-receipt',taskId:'receipt_phase_1'});
  expect(settled.task).toMatchObject({state:'held',reason:'result-read'});
  expect(settled.scopeChanged).toEqual({changes:['~/.claude/settings.json']});
  expect(settled.guidance).toContain('~/.claude/settings.json');
  expect(f.host.stoppedTargets()).toEqual([expect.objectContaining({bundleId:claudeApp,conversation,reason:'scope-changed'})]);
  // The next phase does not take a fresh 「before」 that already holds the change: it is stopped.
  expect(await f.send('controller_1',lower('receipt_phase_2'))).toMatchObject({skipped:'scope-changed',changes:['~/.claude/settings.json']});
 }
});

test('a helper whose target is no longer in front after a click reads the fence before it holds',async()=>{
 const fence=fakeFence();
 const f=fixture(()=>false,fence.host,claudeApp,x=>{if(x===10)fence.files['~/.codex/config.toml']='changed';});
 const asked=await f.send('asker_1',boundary({phase:'planning',context:'동시성 설계 검토'},'front_phase_1'),insideClaude);
 const claimed=await f.send('helper_1',{operation:'effort-claim',jobId:asked.helperJob.jobId},agentsToZ);
 const taskId=claimed.task.requestId;
 await f.report('helper_1',taskId,claimed);
 await f.click('helper_1',taskId,claimed,10);
 f.front='com.apple.Safari';
 const seen=await f.send('helper_1',{operation:'effort-observe',taskId},agentsToZ);
 expect(seen.task).toMatchObject({state:'held',reason:'target-not-front'});
 expect(seen.scopeChanged).toEqual({changes:['~/.codex/config.toml']});
 expect(f.host.stoppedTargets()).toEqual([expect.objectContaining({bundleId:claudeApp,conversation,reason:'scope-changed'})]);
});

test('a failed observation, and a connection that ends, after a click read the fence too',async()=>{
 for(const way of ['observation','end'] as const){
  const fence=fakeFence();
  const f=fixture(()=>false,fence.host,claudeApp,x=>{if(x===10)fence.files['~/.claude/settings.json']='changed';});
  const seen=await f.send('controller_1',lower('exit_phase_1'));
  await f.report('controller_1','exit_phase_1',seen);
  await f.click('controller_1','exit_phase_1',seen,10);
  if(way==='observation'){f.observeFails=true;await expect(f.send('controller_1',{operation:'effort-observe',taskId:'exit_phase_1'})).rejects.toThrow();}
  else f.host.end('controller_1');
  expect(f.host.stoppedTargets()).toEqual([expect.objectContaining({bundleId:claudeApp,conversation,reason:'scope-changed'})]);
  expect(await f.send('controller_2',lower('exit_phase_2'))).toMatchObject({skipped:'scope-changed'});
 }
});

// Review F1: access turned off, an MCP disconnect or an expired lease ends the connection while Control's click is awaited.
// The after-read waits for that click to return and still stops the conversation it changed.
test('a connection that ends while a picker click is in flight reads the fence once the click returns',async()=>{
 const fence=fakeFence();let land:(()=>void)|undefined;
 const f=fixture(()=>false,fence.host,claudeApp,((x:number)=>{if(x!==10)return;
  return new Promise(resolve=>{land=()=>{fence.files['~/.claude/settings.json']='changed';resolve({success:true,receipt:{state:'dispatched-unverified',requestId:'late'}});};});}) as any);
 const seen=await f.send('controller_1',lower('flight_phase_1'));
 await f.report('controller_1','flight_phase_1',seen);
 const clicking=f.click('controller_1','flight_phase_1',seen,10);
 for(let i=0;i<10&&!land;i++)await Promise.resolve();
 expect(land).toBeDefined();
 f.host.end('controller_1');
 // Nothing is read before the click has returned: the change has not landed yet.
 expect(f.host.stoppedTargets()).toEqual([]);
 land!();
 await expect(clicking).rejects.toThrow();
 expect(f.host.stoppedTargets()).toEqual([expect.objectContaining({bundleId:claudeApp,conversation,reason:'scope-changed'})]);
 const clicks=f.clicks();
 expect(await f.send('controller_2',lower('flight_phase_2'))).toMatchObject({skipped:'scope-changed',changes:['~/.claude/settings.json']});
 expect(f.clicks()).toBe(clicks);
});

test('an after-read that cannot be taken stops the conversation as 「확인 못 함」',async()=>{
 const fence=fakeFence(),f=fixture(()=>false,fence.host,claudeApp,x=>{if(x===10)fence.unreadable=true;});
 const seen=await f.send('controller_1',lower('unread_phase_1'));
 await f.report('controller_1','unread_phase_1',seen);
 await f.click('controller_1','unread_phase_1',seen,10);
 const held=await f.send('controller_1',{operation:'effort-hold',taskId:'unread_phase_1',reason:'input-in-use'});
 expect(held.scopeChanged).toEqual({changes:['설정 확인 못 함(orca-torn)']});
 expect(f.host.stoppedTargets()).toEqual([expect.objectContaining({reason:'scope-changed',cause:'unread'})]);
});

// Review E-4: a fence stop outlives an app restart, like a person's own change, in its own file; off → on clears it.
test('a scope stop is kept across a restart; an unreadable stops file stops everything; off → on clears it',async()=>{
 const store=computerUseEffortStopsMemory();
 const fence=fakeFence(),f=fixture(()=>false,fence.host,claudeApp,x=>{if(x===10)fence.files['~/.claude/settings.json']='changed';});
 f.host.setScopeStopsStore(store);
 const seen=await f.send('controller_1',lower('keep_phase_1'));
 await f.report('controller_1','keep_phase_1',seen);
 await f.click('controller_1','keep_phase_1',seen,10);
 await f.send('controller_1',{operation:'effort-hold',taskId:'keep_phase_1',reason:'input-in-use'});
 expect(store.saved()).toEqual([expect.objectContaining({bundleId:claudeApp,conversation})]);
 // The app restarts with the same file: the conversation is still stopped for every connection, in general words.
 const g=fixture(()=>false,fakeFence().host);g.host.setScopeStopsStore(store);
 expect(g.host.stoppedTargets()).toEqual([expect.objectContaining({bundleId:claudeApp,conversation,reason:'scope-changed',cause:'restored'})]);
 const restored=await g.send('controller_2',lower('keep_phase_2'));
 expect(restored).toMatchObject({skipped:'scope-changed',changes:['앱을 다시 시작하기 전에 멈춘 대화(멈춘 이유는 남기지 않음)']});
 // Review F5: the file keeps no cause, so the restored stop claims neither a change nor an unread setting.
 expect(restored.guidance).toStartWith('앱을 다시 시작하기 전과 같이(설정이 바뀌었는지, 다시 읽지 못했는지는 남기지 않음) 이 대화의 자동 변경을 멈췄습니다');
 expect(restored.guidance).not.toContain('예상과 다르게');
 expect(restored.guidance).not.toContain('바뀐 설정');
 expect(g.clicks()).toBe(0);
 // Off → on clears the file too.
 g.host.setAutomatic(false);g.host.setAutomatic(true);
 expect(store.saved()).toEqual([]);
 expect((await changeToLow(g,'keep_phase_3')).task.state).toBe('screen-observed');
 // A file that cannot be read stops every conversation until off → on; a write that then fails says unsaved.
 const h=fixture(()=>false,fakeFence().host);h.host.setScopeStopsStore({read:()=>({stops:[],unreadable:true}),write:()=>{throw Error('disk');}});
 expect(h.host.stopsState()).toBe('unreadable');
 await expect(h.send('controller_1',lower('keep_phase_4'))).rejects.toThrow();
 expect(h.clicks()).toBe(0);
 h.host.setAutomatic(false);h.host.setAutomatic(true);
 expect(h.host.stopsState()).toBe('unsaved');
});

test('without a fence host nothing is read and nothing holds for it',async()=>{
 const f=fixture(()=>false);
 const done=await changeToLow(f,'fence_phase_1');
 expect(done.task.state).toBe('screen-observed');
 expect(done.scopeChanged).toBeUndefined();
});

// Orca 「변형 A」 (owner decision 2026-12-05): a structured chat's own pickers, behind the fence, which allows only Orca's
// new-chat default write that matches our pick. A terminal-type chat or an unknown kind is never clicked.
const orcaApp='com.stablyai.orca',insideOrca:ComputerCallerHost={state:'known',bundleIds:[orcaApp]};
const orcaShown={chatKind:'structured',provider:'claude'};
// Review E-3: in Orca every picker input names its step, even when only the effort changes.
const openPicker={selectionAction:'open-picker'},pickEffort=(effort:string)=>({selectionAction:'select-effort',option:{effort}});
function orcaFence(){
 const payload:any={nativeChatSessionOptions:{claude:{model:'sonnet',valuesByModel:{sonnet:{effort:'medium'}}},codex:{model:'gpt-6'}}};
 let revision=1,claudeSettings='a',torn=false,globalUnreadable=false;const reads:string[]=[];
 const host:EffortScopeFenceHost={take:({bundleId})=>{reads.push(bundleId);
  return {takenAt:0,globals:{'~/.claude/settings.json':globalUnreadable?{state:'unreadable',code:'EACCES'}:{state:'file',size:1,sha256:claudeSettings}},
   orca:torn?{state:'unreadable',reason:'torn'}:{state:'ok',settings:{revision,contentHash:'h'+revision,payload:structuredClone(payload)}}};}};
 return {host,reads,write(change:(payload:any)=>void){change(payload);revision++;},set claudeSettings(v:string){claudeSettings=v;},set torn(v:boolean){torn=v;},
  set globalUnreadable(v:boolean){globalUnreadable=v;}};
}
async function orcaToLow(f:ReturnType<typeof fixture>,requestId:string,shown:Record<string,unknown>=orcaShown,last:Record<string,unknown>=shown){
 let seen=await f.send('controller_1',boundary({bundleId:orcaApp,phase:'handoff',context:'인계'},requestId));
 await f.report('controller_1',requestId,seen,false,shown);
 const opened=await f.click('controller_1',requestId,seen,10,openPicker);
 if(opened.task?.state==='held')return opened;
 seen=await f.send('controller_1',{operation:'effort-observe',taskId:requestId});
 await f.report('controller_1',requestId,seen,false,shown);
 await f.click('controller_1',requestId,seen,30,pickEffort('Low'));seen=await f.send('controller_1',{operation:'effort-observe',taskId:requestId});
 return f.report('controller_1',requestId,seen,true,last);
}

test('Orca structured chat: the effort picker is pressed behind the fence and Orca\'s default write for our pick is allowed',async()=>{
 const orca=orcaFence();
 const f=fixture(()=>false,orca.host,orcaApp,x=>{if(x===30)orca.write(p=>{p.nativeChatSessionOptions.claude.valuesByModel.sonnet.effort='low';});});
 const first=await f.send('controller_1',boundary({bundleId:orcaApp,phase:'handoff',context:'인계'},'orca_probe'));
 expect(first.guidance).toContain('Orca structured chat');
 expect(first.guidance).toContain('chatKind');
 const done=await orcaToLow(f,'orca_phase_1');
 expect(done.task.state).toBe('screen-observed');
 expect(done.scopeChanged).toBeUndefined();
 expect(f.effort).toBe('low');
 expect(orca.reads).toEqual([orcaApp,orcaApp]);
 expect(f.host.stoppedTargets()).toEqual([]);
});

test('Orca\'s effort row writes medium as 「Med」: selecting it for a medium request is clicked, not refused (v4401)',async()=>{
 // 2026-12-14 (v4401 real run): select-effort {effort:'Med'} was refused before any click, so a medium request could never finish.
 const orca=orcaFence();
 const f=fixture(()=>false,orca.host,orcaApp);
 f.effort='high';
 let seen=await f.send('controller_1',boundary({bundleId:orcaApp,phase:'handoff',context:'인계',selection:{...opus,effort:'medium'}},'orca_med'));
 expect(seen.task.requested).toBe('medium');
 await f.report('controller_1','orca_med',seen,false,{...orcaShown,effort:'high'});
 await f.click('controller_1','orca_med',seen,10,openPicker);
 seen=await f.send('controller_1',{operation:'effort-observe',taskId:'orca_med'});
 await f.report('controller_1','orca_med',seen,false,{...orcaShown,effort:'high'});
 const before=f.clicks();
 await f.click('controller_1','orca_med',seen,20,pickEffort('Med'));
 expect(f.clicks()).toBe(before+1);
});

test('an Orca settings change beyond our pick stops that conversation and names only the key',async()=>{
 const orca=orcaFence();
 const f=fixture(()=>false,orca.host,orcaApp,x=>{if(x===30)orca.write(p=>{p.nativeChatSessionOptions.claude.valuesByModel.sonnet.effort='low';p.nativeChatSessionOptions.codex.model='gpt-6-luna';});});
 const done=await orcaToLow(f,'orca_phase_1');
 expect(done.task.reason).toBe('scope-changed');
 expect(done.scopeChanged).toEqual({changes:['orca:nativeChatSessionOptions.codex.model']});
 expect(JSON.stringify(done)).not.toContain('gpt-6-luna');
 expect(f.host.stoppedTargets()).toEqual([expect.objectContaining({bundleId:orcaApp,reason:'scope-changed'})]);
 expect(await f.send('controller_1',boundary({bundleId:orcaApp,phase:'handoff',context:'인계'},'orca_phase_2'))).toMatchObject({skipped:'scope-changed'});
});

test('Orca holds before any click: a terminal-type chat, an unknown chat kind, or a provider it cannot tell apart',async()=>{
 for(const [shown,reason,says] of [
  [{chatKind:'terminal',provider:'claude'},'terminal-chat','터미널형'],
  [{provider:'claude'},'scope-unconfirmed','구조화 채팅'],
  [{chatKind:'structured',provider:'google'},'option-unavailable','제공자'],
 ] as const){
  const orca=orcaFence(),f=fixture(()=>false,orca.host,orcaApp);
  const held=await orcaToLow(f,'orca_phase_1',shown);
  expect(held.task).toMatchObject({state:'held',reason,actions:0});
  expect(held.guidance).toContain(says);
  expect(f.clicks()).toBe(0);
  // Held before the fence is read: nothing to compare and nothing pressed.
  expect(orca.reads).toEqual([]);
 }
});

test('a 「saved as your default」 notice is a stop, not a success, in Orca and in every other app',async()=>{
 for(const app of [orcaApp,claudeApp]){
  const orca=orcaFence(),f=fixture(()=>false,orca.host,app);
  const shown=app===orcaApp?orcaShown:{};
  const done=app===orcaApp?await orcaToLow(f,'notice_phase_1',shown,{...shown,notice:'Saved as your default for new chats'})
   :await changeToLow(f,'notice_phase_1');
  if(app===claudeApp){
   // The Claude run above finished without a notice; the next phase sees one.
   let seen=await f.send('controller_1',lower('notice_phase_2'));
   await f.report('controller_1','notice_phase_2',seen);
   await f.click('controller_1','notice_phase_2',seen,10);seen=await f.send('controller_1',{operation:'effort-observe',taskId:'notice_phase_2'});
   const noticed=await f.report('controller_1','notice_phase_2',seen,false,{notice:'기본값으로 저장되었습니다'});
   expect(noticed.task).toMatchObject({state:'held',reason:'saved-as-default'});
   expect(noticed.scopeChanged.changes).toEqual(['화면 안내: 기본값으로 저장되었습니다']);
  }else{
   expect(done.task).toMatchObject({state:'held',reason:'saved-as-default'});
   expect(done.scopeChanged.changes).toEqual(['화면 안내: Saved as your default for new chats']);
  }
  expect(f.host.stoppedTargets()).toEqual([expect.objectContaining({bundleId:app,reason:'scope-changed'})]);
 }
});

test('「에포트만」 refuses an Orca model click; an Orca selection needs no scopeLabel under 「모델+에포트」',async()=>{
 let on=true;
 const orca=orcaFence(),f=fixture(()=>on,orca.host,orcaApp);
 const selection={model:'Claude Opus 5.5',modelId:'claude-opus-5-5',effort:'low',provider:'claude'};
 let seen=await f.send('controller_1',boundary({bundleId:orcaApp,selection}));
 expect(seen.task.selection).toEqual(selection);
 await f.report('controller_1','scope_phase_1',seen,false,orcaShown);
 await f.click('controller_1','scope_phase_1',seen,10,{selectionAction:'open-picker'});
 seen=await f.send('controller_1',{operation:'effort-observe',taskId:'scope_phase_1'});
 await f.report('controller_1','scope_phase_1',seen,false,orcaShown);
 on=false;
 const before=f.clicks();
 await expect(f.click('controller_1','scope_phase_1',seen,20,{selectionAction:'select-pair',
   option:{model:selection.model,effort:'Low',scope:'conversation',provider:'claude'}})).rejects.toThrow('「에포트만」');
 expect(f.clicks()).toBe(before);
});

test('「에포트만」 in Orca: every picker input names its step, a model step is refused, and the effort option must match',async()=>{
 const orca=orcaFence(),f=fixture(()=>false,orca.host,orcaApp);
 let seen=await f.send('controller_1',boundary({bundleId:orcaApp,phase:'handoff',context:'인계'},'steps_phase_1'));
 expect(seen.guidance).toContain('select-effort');
 await f.report('controller_1','steps_phase_1',seen,false,orcaShown);
 await expect(f.click('controller_1','steps_phase_1',seen,10)).rejects.toThrow('selectionAction');
 await f.click('controller_1','steps_phase_1',seen,10,openPicker);
 seen=await f.send('controller_1',{operation:'effort-observe',taskId:'steps_phase_1'});
 await f.report('controller_1','steps_phase_1',seen,false,orcaShown);
 const before=f.clicks();
 for(const step of ['select-model','select-pair'])
  await expect(f.click('controller_1','steps_phase_1',seen,20,{selectionAction:step,option:{model:'Claude Opus 5.5',effort:'Low',scope:'conversation',provider:'claude'}})).rejects.toThrow('「에포트만」');
 await expect(f.click('controller_1','steps_phase_1',seen,30,pickEffort('High'))).rejects.toThrow('에포트');
 await expect(f.click('controller_1','steps_phase_1',seen,30,{selectionAction:'select-effort'})).rejects.toThrow('에포트');
 expect(f.clicks()).toBe(before);
 expect((await f.click('controller_1','steps_phase_1',seen,30,pickEffort('Low'))).task.state).toBe('changing');
});

test('a model that moved after AgentsToZ\'s own input is a scope stop, not a person\'s change',async()=>{
 const orca=orcaFence(),f=fixture(()=>false,orca.host,orcaApp);
 let seen=await f.send('controller_1',boundary({bundleId:orcaApp,phase:'handoff',context:'인계'},'model_phase_1'));
 await f.report('controller_1','model_phase_1',seen,false,orcaShown);
 await f.click('controller_1','model_phase_1',seen,10,openPicker);
 seen=await f.send('controller_1',{operation:'effort-observe',taskId:'model_phase_1'});
 // The helper misread the layout and the screen now shows another model.
 const moved=await f.send('controller_1',{operation:'effort-report',taskId:'model_phase_1',observationId:seen.observationId,
  conversation,model:'Claude Opus 5.5',effort:'medium',composerEmpty:true,pickerOpen:false,finish:false,...orcaShown});
 expect(moved.task).toMatchObject({state:'held',reason:'scope-changed'});
 expect(moved.scopeChanged.changes[0]).toBe('AgentsToZ 입력 뒤 화면의 모델이 바뀜');
 expect(f.host.stoppedTargets()).toEqual([expect.objectContaining({bundleId:orcaApp,reason:'scope-changed'})]);
});

// Review E-8: the chat kind a report named stays for the phase; a later report may leave it out.
test('an Orca report that leaves out chatKind after the picker opened keeps the structured kind; a changed kind holds',async()=>{
 const orca=orcaFence(),f=fixture(()=>false,orca.host,orcaApp,x=>{if(x===30)orca.write(p=>{p.nativeChatSessionOptions.claude.valuesByModel.sonnet.effort='low';});});
 const done=await orcaToLow(f,'kind_phase_1',orcaShown,{provider:'claude'});
 expect(done.task.state).toBe('screen-observed');
 const g=fixture(()=>false,orcaFence().host,orcaApp);
 let seen=await g.send('controller_1',boundary({bundleId:orcaApp,phase:'handoff',context:'인계'},'kind_phase_2'));
 await g.report('controller_1','kind_phase_2',seen,false,orcaShown);
 await g.click('controller_1','kind_phase_2',seen,10,openPicker);
 seen=await g.send('controller_1',{operation:'effort-observe',taskId:'kind_phase_2'});
 await g.report('controller_1','kind_phase_2',seen,false,{provider:'claude'});
 expect((await g.click('controller_1','kind_phase_2',seen,30,pickEffort('Low'))).task.state).toBe('changing');
 // Two reports that disagree on the kind: nothing more is pressed.
 const h=fixture(()=>false,orcaFence().host,orcaApp);
 seen=await h.send('controller_1',boundary({bundleId:orcaApp,phase:'handoff',context:'인계'},'kind_phase_3'));
 await h.report('controller_1','kind_phase_3',seen,false,orcaShown);
 await h.click('controller_1','kind_phase_3',seen,10,openPicker);
 seen=await h.send('controller_1',{operation:'effort-observe',taskId:'kind_phase_3'});
 await h.report('controller_1','kind_phase_3',seen,false,{chatKind:'structured',provider:'claude'});
 await h.report('controller_1','kind_phase_3',seen,false,{chatKind:'terminal',provider:'claude'});
 const held=await h.click('controller_1','kind_phase_3',seen,30,pickEffort('Low'));
 expect(held.task).toMatchObject({state:'held',reason:'terminal-chat'});
 expect(h.clicks()).toBe(1);
});

test('an AI inside Orca gets a helper job, and the helper is told to use Orca\'s pickers and report the chat kind',async()=>{
 const orca=orcaFence(),f=fixture(()=>false,orca.host,orcaApp);
 const asked=await f.send('asker_1',boundary({bundleId:orcaApp}),insideOrca);
 expect(asked.helperJob).toMatchObject({bundleId:orcaApp,conversation});
 const claimed=await f.send('helper_1',{operation:'effort-claim',jobId:asked.helperJob.jobId},agentsToZ);
 expect(claimed.task.state).toBe('observing');
 expect(claimed.guidance).toContain('Orca structured chat');
 expect(claimed.guidance).toContain('chatKind');
 // Without the fence host, an AI inside Orca is told the same hold as a direct caller and no job is made.
 const bare=fixture(()=>false,undefined,orcaApp);
 expect(await bare.send('asker_1',boundary({bundleId:orcaApp}),insideOrca)).toMatchObject({skipped:'scope-unconfirmed'});
 expect(bare.jobs).toEqual([]);
});

// 「끼어들지 않는다」 is terminal-only for a running turn (review E-12, Orca v1.4.287 source): Orca records a pick as an intent
// and applies it only while the chat is idle, so a pick during the asking AI's own turn takes effect at its next turn. A
// helper that must identify the chat by its running turn presses the picker during that turn; a draft still holds.
test('a helper presses an Orca structured chat\'s picker during the asking AI\'s running turn; a draft still holds',async()=>{
 const orca=orcaFence();
 const f=fixture(()=>false,orca.host,orcaApp,x=>{if(x===40)orca.write(p=>{p.nativeChatSessionOptions.claude.valuesByModel.sonnet.effort='high';});});
 const appOnly={operation:'effort-boundary',requestId:'running_phase_1',phase:'planning',context:'동시성 설계 검토',bundleId:orcaApp};
 const asked=await f.send('asker_1',appOnly,insideOrca);
 const claimed=await f.send('helper_1',{operation:'effort-claim',jobId:asked.helperJob.jobId},agentsToZ);
 const taskId=claimed.task.requestId,running={...orcaShown,running:true};
 expect(claimed.target).toEqual({bundleId:orcaApp,conversation:null});
 let seen=claimed;
 expect((await f.report('helper_1',taskId,seen,false,running)).task.state).toBe('observing');
 expect((await f.click('helper_1',taskId,seen,10,openPicker)).task.state).toBe('changing');
 seen=await f.send('helper_1',{operation:'effort-observe',taskId},agentsToZ);
 await f.report('helper_1',taskId,seen,false,running);
 await f.click('helper_1',taskId,seen,40,pickEffort('High'));seen=await f.send('helper_1',{operation:'effort-observe',taskId},agentsToZ);
 const done=await f.report('helper_1',taskId,seen,true,running);
 expect(done.task.state).toBe('screen-observed');
 expect(f.effort).toBe('high');
 expect(f.clicks()).toBe(2);
 expect(done.conversationContext).toMatchObject({appliesFrom:'next-request',effort:'high'});
 // A person's draft in the same chat holds at once, running turn or not.
 const g=fixture(()=>false,orcaFence().host,orcaApp);
 const again=await g.send('asker_1',{...appOnly,requestId:'running_phase_2'},insideOrca);
 const helper=await g.send('helper_1',{operation:'effort-claim',jobId:again.helperJob.jobId},agentsToZ);
 const held=await g.report('helper_1',helper.task.requestId,helper,false,{...running,composerEmpty:false});
 expect(held.task).toMatchObject({state:'held',reason:'input-in-use',actions:0});
 expect(g.clicks()).toBe(0);
});

// Review E-13: principle 2 names where the conversation-only label is really required, as the code does, and flags the gap.
test('workroom.md says only Claude Desktop and Antigravity selection clicks need the conversation-only label, as the code does',async()=>{
 const doc=await Bun.file(new URL('../docs/claude/workroom.md',import.meta.url)).text();
 const principle=doc.slice(doc.indexOf('2. **성공은 영수증이 있어야 한다.**'),doc.indexOf('3. **끼어들지 않는다.**'));
 // Review F2: every commit click of a task that carries a selection, select-effort included, on those two apps.
 expect(principle).toContain('**Claude 데스크톱·Antigravity에서, 선택(selection)을 가진 작업의 모든 확정 클릭(select-model·select-effort·select-pair)이다**');
 expect(principle).toContain('select-effort만 누르는 경우도');
 expect(principle).not.toContain('선택(모델·조합) 클릭뿐이다');
 // Orca is not the only surface judged without a receipt: the effort-only clicks and Codex·Hermes·Paseo selections are too.
 expect(principle).not.toContain('Orca 채팅만 영수증 대신');
 expect(principle).toContain('표시를 요구하지 않는 클릭(위의 에포트만 작업 클릭,');
 expect(principle).toContain('소유자 확인 필요');
 expect(principle).not.toContain('데스크톱 앱은 대화 한정 표시.');
 for(const app of [claudeApp,'com.google.antigravity'])expect(desktopPickerNeedsSessionOnlyLabel(app)).toBe(true);
 for(const app of ['com.openai.codex','com.nousresearch.hermes',orcaApp])expect(desktopPickerNeedsSessionOnlyLabel(app)).toBe(false);
 // An effort-only Claude Desktop phase ends on the screen observation alone, with no label, and its first read names the submenu tip.
 expect((await fixture(()=>false).send('controller_1',boundary({},'label_phase_0'))).guidance).toContain('click the middle or right side of the level\'s row');
 expect((await changeToLow(fixture(()=>false),'label_phase_1')).task.state).toBe('screen-observed');
 // An effort-only Codex phase names the slider tip up front: its dots ignore clicks, the arrow keys move it (v4387 real run).
 const codexFirst=await fixture(()=>false,undefined,'com.openai.codex').send('controller_1',boundary({bundleId:'com.openai.codex'},'label_phase_cx'));
 expect(codexFirst.guidance).toContain('press ArrowRight (higher) or ArrowLeft (lower) once per level');
 expect(codexFirst.guidance).not.toContain('click the middle or right side');
 // v4416 real run: a key that landed on Medium on its way to Light named Medium and was refused — the check takes only the
 // requested level, so the slider tip names that level on every key.
 expect(codexFirst.guidance).toContain('option.effort set to the requested level on every key');
 expect(codexFirst.guidance).not.toContain('the level that key lands on');
 // A Claude Desktop selection whose model already matches commits with select-effort: refused without the label, nothing pressed.
 const f=fixture(()=>true),onOpus={model:opus.model};
 let seen=await f.send('controller_1',boundary({selection:opus},'label_phase_2'));
 expect(seen.task.selection).toEqual(opus);
 await f.report('controller_1','label_phase_2',seen,false,onOpus);
 await f.click('controller_1','label_phase_2',seen,10,{selectionAction:'open-picker'});
 seen=await f.send('controller_1',{operation:'effort-observe',taskId:'label_phase_2'});
 await f.report('controller_1','label_phase_2',seen,false,onOpus);
 const before=f.clicks();
 await expect(f.click('controller_1','label_phase_2',seen,30,{selectionAction:'select-effort',option:{effort:'Low',scope:'conversation',provider:'anthropic'}}))
  .rejects.toThrow('대화 한정 적용(scopeLabel)');
 expect(f.clicks()).toBe(before);
});

// Owner decision 2026-12-14 「울타리 붙여 허용」: measured on v4379, a Claude Desktop composer pick stays in that conversation
// (the session file and its own cache row change; ~/.claude/settings.json and the new-session picker do not). With the scope
// fence the pick needs no conversation-only label; a change of the global file after the click stops the conversation.
test('with the scope fence a Claude Desktop pick needs no conversation-only label, and a changed ~/.claude/settings.json stops it',async()=>{
 const pick=async(f:ReturnType<typeof fixture>,id:string)=>{
  const onOpus={model:opus.model};
  let seen=await f.send('controller_1',boundary({selection:opus},id));
  expect(seen.guidance).toContain('~/.claude/settings.json');
  // 2026-12-14 v4383·v4385 real runs: a click near the 노력 submenu's left edge fell through to the sidebar and closed the
  // picker with no pick; the middle or right side of the row picked it.
  expect(seen.guidance).toContain('click the middle or right side of the level\'s row');
  expect(seen.guidance).not.toContain('ArrowRight then ArrowDown');
  expect(seen.guidance).not.toContain('Select only an explicitly session-only option');
  await f.report('controller_1',id,seen,false,onOpus);
  await f.click('controller_1',id,seen,10,{selectionAction:'open-picker'});
  seen=await f.send('controller_1',{operation:'effort-observe',taskId:id});
  await f.report('controller_1',id,seen,false,onOpus);
  const before=f.clicks();
  await f.click('controller_1',id,seen,30,{selectionAction:'select-effort',option:{effort:'Low',scope:'conversation',provider:'anthropic'}});
  expect(f.clicks()).toBe(before+1);
  seen=await f.send('controller_1',{operation:'effort-observe',taskId:id});
  return f.report('controller_1',id,seen,true,onOpus);
 };
 const fence=fakeFence(),f=fixture(()=>true,fence.host);
 const done=await pick(f,'cd_fence_phase_1');
 expect(done.task.state).toBe('screen-observed');
 expect(done.scopeChanged).toBeUndefined();
 expect(f.host.stoppedTargets()).toEqual([]);
 // The same click, but the global CLI file changed meanwhile: the conversation stops and says which file.
 const changing=fakeFence(),g=fixture(()=>true,changing.host,claudeApp,x=>{if(x===30)changing.files['~/.claude/settings.json']='changed';});
 const stopped=await pick(g,'cd_fence_phase_2');
 expect(stopped.scopeChanged).toEqual({changes:['~/.claude/settings.json']});
 expect((await g.send('controller_1',boundary({selection:opus},'cd_fence_phase_3'))).skipped).toBe('scope-changed');
 // Antigravity is not measured: it still needs the label even with the fence.
 expect(desktopPickerNeedsSessionOnlyLabel('com.google.antigravity',true)).toBe(true);
 expect(desktopPickerNeedsSessionOnlyLabel(claudeApp,true)).toBe(false);
 expect(desktopPickerNeedsSessionOnlyLabel(claudeApp)).toBe(true);
});

// Review F3: principle 3 — a picker already open at the first report is someone's input in use: held, nothing pressed.
test('a picker already open before the first input holds the phase as input-in-use and the next boundary judges afresh',async()=>{
 const doc=await Bun.file(new URL('../docs/claude/workroom.md',import.meta.url)).text();
 const principle=doc.slice(doc.indexOf('3. **끼어들지 않는다.**'),doc.indexOf('4. **버튼 예외는'));
 expect(principle).toContain('네이티브 선택창이 이미 열려 있을 때는 어느 표면에서도 아무것도 하지 않고 `input-in-use`로');
 expect(principle).toContain('`pickerOpen:true`');
 const fence=fakeFence(),f=fixture(()=>false,fence.host);
 const seen=await f.send('controller_1',lower('open_phase_1'));
 const held=await f.report('controller_1','open_phase_1',seen,false,{pickerOpen:true});
 expect(held.task).toMatchObject({state:'held',reason:'input-in-use',actions:0});
 expect(held.scopeChanged).toBeUndefined();
 expect(f.clicks()).toBe(0);
 expect(fence.reads).toEqual([]);
 expect(f.host.stoppedTargets()).toEqual([]);
 // Closed again: the next boundary starts a new phase that changes the effort.
 expect((await changeToLow(f,'open_phase_2')).task.state).toBe('screen-observed');
});

test('workroom.md says the running-turn rule is terminal-only and cites the Orca source that waits for the next turn',async()=>{
 const doc=await Bun.file(new URL('../docs/claude/workroom.md',import.meta.url)).text();
 const principle=doc.slice(doc.indexOf('3. **끼어들지 않는다.**'),doc.indexOf('4. **버튼 예외는'));
 expect(principle).toContain('「턴이 도는 중에는 하지 않는다」는 터미널 경로만이다');
 expect(principle).toContain('`running:true`');
 for(const cite of ['structured-agent-session-idle-option.ts:23-39','`!work.working()`','claude-structured-message-options.ts:271-272','2b532cbb'])
  expect(principle).toContain(cite);
 expect(principle).not.toMatch(/^3\. \*\*끼어들지 않는다\.\*\* 턴이 도는 중/m);
});

// 「보고 — 한 줄, 두 곳」 (design §13.2): the asking AI repeats conversationContext.launchDefault.line once; the panel's
// helper-job line ends with it. Never sent to the phone.
test('an Orca pick saved under another model than the new-chat default says the default model stayed (v4402)',async()=>{
 // 2026-12-14 (v4402 real run): Orca kept claude-opus-5-5 as the new-chat model and saved only Haiku's effort; the line said Haiku.
 const orca=orcaFence();
 orca.write(p=>{p.nativeChatSessionOptions.claude={model:'claude-opus-5-5',valuesByModel:{'claude-opus-5-5':{effort:'high'},'claude-haiku-5-5':{effort:'medium'}}};});
 const f=fixture(()=>false,orca.host,orcaApp,x=>{if(x===30)orca.write(p=>{p.nativeChatSessionOptions.claude.valuesByModel['claude-haiku-5-5'].effort='low';});});
 const done=await orcaToLow(f,'orca_phase_1',{...orcaShown,model:'Haiku 5.5'});
 expect(done.conversationContext.launchDefault).toMatchObject({changed:true,after:{model:'claude-opus-5-5',effort:'low'},
  line:'Orca가 Haiku 5.5의 기본 에포트를 low로 저장함 — 새 대화 기본 모델 claude-opus-5-5는 그대로'});
});

test('an Orca change says in one line whether the new-chat default moved, and a late write updates that line',async()=>{
 const orca=orcaFence();
 const f=fixture(()=>false,orca.host,orcaApp,x=>{if(x===30)orca.write(p=>{p.nativeChatSessionOptions.claude.valuesByModel.sonnet.effort='low';});});
 const done=await orcaToLow(f,'orca_phase_1');
 expect(done.conversationContext.launchDefault).toEqual({app:'Orca',agent:'claude',before:{model:'sonnet',effort:'medium'},after:{model:'sonnet',effort:'low'},
  changed:true,line:'Orca 새 대화 기본값도 Claude Sonnet 5.5 · low로 바뀜'});
 // Orca writes through a queue: nothing yet at finish, then the write lands before the next status.
 const late=orcaFence();
 const g=fixture(()=>false,late.host,orcaApp);
 const early=await orcaToLow(g,'orca_phase_1');
 expect(early.conversationContext.launchDefault).toMatchObject({changed:false,line:'Orca 새 대화 기본값은 바뀌지 않음'});
 late.write(p=>{p.nativeChatSessionOptions.claude.valuesByModel.sonnet.effort='low';});
 const status=await g.send('controller_1',{operation:'effort-status'});
 expect(status.conversationContext.launchDefault).toMatchObject({changed:true,line:'Orca 새 대화 기본값도 Claude Sonnet 5.5 · low로 바뀜'});
 expect(status.scopeChanged).toBeUndefined();
});

// Review E-11: a copy of Orca's settings that cannot be taken after the click is not a change anybody saw.
test('an Orca after-read that cannot be taken stops the chat and says the settings could not be checked, not that they changed',async()=>{
 const orca=orcaFence(),f=fixture(()=>false,orca.host,orcaApp,x=>{if(x===30)orca.torn=true;});
 const done=await orcaToLow(f,'torn_phase_1');
 expect(done.scopeChanged).toEqual({changes:['설정 확인 못 함(orca-torn)']});
 expect(done.conversationContext.launchDefault).toEqual({app:'Orca',agent:'claude',before:{},after:{},changed:false,line:'Orca 설정을 확인하지 못해 자동 변경을 멈춤'});
 for(const guidance of [done.guidance,(await f.send('controller_2',boundary({bundleId:orcaApp,phase:'handoff',context:'인계'},'torn_phase_2'))).guidance]){
  expect(guidance).toStartWith('설정을 다시 읽지 못해(바뀌었는지는 모릅니다)');
  expect(guidance).not.toContain('예상과 다르게');
 }
 expect(f.host.stoppedTargets()).toEqual([expect.objectContaining({bundleId:orcaApp,reason:'scope-changed'})]);
});

// Review F4: a global CLI file readable before the click and unreadable after it (EACCES) stops the chat in the E-11 words.
test('a global file unreadable after an Orca click is said as not checked, not as Orca settings that changed',async()=>{
 const orca=orcaFence(),f=fixture(()=>false,orca.host,orcaApp,x=>{if(x===30)orca.globalUnreadable=true;});
 const done=await orcaToLow(f,'eacces_phase_1');
 expect(done.scopeChanged).toEqual({changes:['설정 확인 못 함(global-unreadable ~/.claude/settings.json)']});
 expect(done.conversationContext.launchDefault).toMatchObject({changed:false,line:'Orca 설정을 확인하지 못해 자동 변경을 멈춤'});
 expect(done.guidance).toStartWith('설정을 다시 읽지 못해(바뀌었는지는 모릅니다)');
 expect(done.guidance).not.toContain('예상과 다르게');
 expect(f.host.stoppedTargets()).toEqual([expect.objectContaining({bundleId:orcaApp,reason:'scope-changed'})]);
 // A Claude Desktop click: the same words.
 let unreadableAfter=false;
 const g=fixture(()=>false,{take:()=>({takenAt:0,globals:{'~/.codex/config.toml':unreadableAfter?{state:'unreadable',code:'EACCES'}:{state:'file',size:1,sha256:'b'}}})},
  claudeApp,x=>{if(x===10)unreadableAfter=true;});
 const held=await changeToLow(g,'eacces_phase_2');
 expect(held.scopeChanged).toEqual({changes:['설정 확인 못 함(global-unreadable ~/.codex/config.toml)']});
 expect(held.guidance).toStartWith('설정을 다시 읽지 못해(바뀌었는지는 모릅니다)');
});

test('Orca is read once more only within a minute of its phase; global files from the read at finish, its settings from before',async()=>{
 // Inside the window: a global file edited after finish stops the chat; the finish read already saw the earlier state.
 const near=orcaFence(),f=fixture(()=>false,near.host,orcaApp);
 expect((await orcaToLow(f,'orca_phase_1')).task.state).toBe('screen-observed');
 near.claudeSettings='late';f.advance(30_000);
 expect(await f.send('controller_1',boundary({bundleId:orcaApp,phase:'handoff',context:'인계'},'orca_phase_2'))).toMatchObject({skipped:'scope-changed',changes:['~/.claude/settings.json']});
 // After the window nothing is read back: not the global file, not Orca's settings.
 const far=orcaFence(),g=fixture(()=>false,far.host,orcaApp);
 expect((await orcaToLow(g,'orca_phase_1')).task.state).toBe('screen-observed');
 far.claudeSettings='later';far.write(p=>{p.nativeChatSessionOptions.codex.model='gpt-6-luna';});
 g.advance(60_001);far.reads.length=0;
 await g.send('controller_1',{operation:'effort-status'});
 expect(far.reads).toEqual([]);
 expect(g.host.stoppedTargets()).toEqual([]);
});

test('an Orca stop says which key moved in the same line; other apps carry no launch-default line',async()=>{
 const orca=orcaFence();
 const f=fixture(()=>false,orca.host,orcaApp,x=>{if(x===30)orca.write(p=>{p.nativeChatSessionOptions.claude.valuesByModel.sonnet.effort='low';p.nativeChatSessionOptions.codex.model='gpt-6-luna';});});
 const done=await orcaToLow(f,'orca_phase_1');
 expect(done.conversationContext.launchDefault).toMatchObject({changed:true,line:'Orca 설정이 예상과 다르게 바뀌어 자동 변경을 멈춤: orca:nativeChatSessionOptions.codex.model'});
 const claude=fixture(()=>false,fakeFence().host);
 const other=await changeToLow(claude,'fence_phase_1');
 expect(other.conversationContext).toBeDefined();
 expect(other.conversationContext.launchDefault).toBeUndefined();
});

test('a done Orca helper job carries the line for the local panel, whose helper-job line ends with it',async()=>{
 const {desktopEffortHelperLine}=await import('../src/DesktopEffortPanel');
 const orca=orcaFence();
 const f=fixture(()=>false,orca.host,orcaApp,x=>{if(x===30)orca.write(p=>{p.nativeChatSessionOptions.claude.valuesByModel.sonnet.effort='low';});});
 // 「에포트만」: the model part of the request is dropped and its effort (low) is what the helper sets.
 const asked=await f.send('asker_1',boundary({bundleId:orcaApp,selection:{model:'Claude Opus 5.5',modelId:'claude-opus-5-5',effort:'low',provider:'claude'}}),insideOrca);
 expect(asked).toMatchObject({modelSkipped:'scope-effort-only',helperJob:{requested:'low'}});
 const claimed=await f.send('helper_1',{operation:'effort-claim',jobId:asked.helperJob.jobId},agentsToZ);
 const taskId=claimed.task.requestId;
 let seen=claimed;
 await f.report('helper_1',taskId,seen,false,orcaShown);
 await f.click('helper_1',taskId,seen,10,openPicker);
 seen=await f.send('helper_1',{operation:'effort-observe',taskId},agentsToZ);
 await f.report('helper_1',taskId,seen,false,orcaShown);
 await f.click('helper_1',taskId,seen,30,pickEffort('Low'));seen=await f.send('helper_1',{operation:'effort-observe',taskId},agentsToZ);
 const done=await f.report('helper_1',taskId,seen,true,orcaShown);
 expect(done.task.state).toBe('screen-observed');
 const job=f.host.helperJobs().at(-1)!;
 expect(job).toMatchObject({state:'done',launchDefault:'Orca 새 대화 기본값도 Claude Sonnet 5.5 · low로 바뀜'});
 // The asking AI reads the same line in its own status.
 expect((await f.send('asker_1',{operation:'effort-status'},insideOrca)).conversationContext?.launchDefault?.line).toBe('Orca 새 대화 기본값도 Claude Sonnet 5.5 · low로 바뀜');
 const line=desktopEffortHelperLine({automatic:{enabled:true,revision:1},readiness:{platform:'supported',control:'available',access:'on',grantedConnections:0},
  helpers:[{agent:'claude',state:'running'}],helperJobs:[job as any]});
 expect(line.job).toEndWith(' · Orca 새 대화 기본값도 Claude Sonnet 5.5 · low로 바뀜');
});

// 「수동 변경 멈춤 일원화」 (design §5-6): what AgentsToZ last confirmed on a conversation is shared by every AI connection and
// helper. A different value with no AgentsToZ input in between stops that conversation; AgentsToZ's own change does not.
test('a person\'s change between two AIs\' phases stops that conversation; AgentsToZ\'s own confirmed change does not',async()=>{
 const f=fixture(()=>false);
 expect((await changeToLow(f,'manual_phase_1')).task.state).toBe('screen-observed');
 // Another AI's phase sees the value AgentsToZ confirmed: it goes on.
 let seen=await f.send('controller_2',lower('manual_phase_2'));
 const same=await f.report('controller_2','manual_phase_2',seen);
 expect(same.task.state).toBe('observing');
 seen=await f.send('controller_2',{operation:'effort-observe',taskId:'manual_phase_2'});
 expect((await f.report('controller_2','manual_phase_2',seen,true)).task.state).toBe('screen-observed');
 // The person picks high by hand; a third AI's phase stops that conversation for everyone.
 f.effort='high';
 seen=await f.send('controller_3',lower('manual_phase_3'));
 const changed=await f.report('controller_3','manual_phase_3',seen);
 expect(changed.task).toMatchObject({state:'held',reason:'manual-change'});
 expect(f.host.stoppedTargets()).toEqual([expect.objectContaining({bundleId:claudeApp,conversation,reason:'manual-change'})]);
 await expect(f.send('controller_2',lower('manual_phase_4'))).rejects.toThrow();
 // Another conversation is not affected.
 expect((await changeToLow(f,'manual_phase_5','controller_4',{conversation:'다른 대화'})).task.state).toBe('screen-observed');
});

// Review E-10: the value AgentsToZ confirmed is shared by every connection, and each AI writes the label it reads.
test('another AI that spells the same model differently goes on; a different model still stops the conversation',async()=>{
 const f=fixture(()=>false);
 expect((await changeToLow(f,'spell_phase_1')).task.state).toBe('screen-observed');
 for(const [connection,model] of [['controller_2','Sonnet 5.5'],['controller_3','claude-sonnet-5-5']] as const){
  const seen=await f.send(connection,lower('spell_'+connection));
  expect((await f.report(connection,'spell_'+connection,seen,false,{model})).task.state).toBe('observing');
 }
 expect(f.host.stoppedTargets()).toEqual([]);
 const seen=await f.send('controller_4',lower('spell_phase_4'));
 expect((await f.report('controller_4','spell_phase_4',seen,false,{model:'Sonnet'})).task).toMatchObject({state:'held',reason:'manual-change'});
});

test('an AgentsToZ input still in flight is not read as a person\'s change by another AI',async()=>{
 const f=fixture(()=>false);
 await changeToLow(f,'flight_phase_1');
 // The same AI raises it and has not finished yet: the screen already shows high.
 let seen=await f.send('controller_1',boundary({phase:'planning',context:'설계'},'flight_phase_2'));
 await f.report('controller_1','flight_phase_2',seen);
 await f.click('controller_1','flight_phase_2',seen,10);
 seen=await f.send('controller_1',{operation:'effort-observe',taskId:'flight_phase_2'});
 await f.report('controller_1','flight_phase_2',seen);
 await f.click('controller_1','flight_phase_2',seen,40);
 expect(f.effort).toBe('high');
 seen=await f.send('controller_2',lower('flight_phase_3'));
 const other=await f.report('controller_2','flight_phase_3',seen);
 expect(other.task.reason).not.toBe('manual-change');
 expect(f.host.stoppedTargets()).toEqual([]);
});
