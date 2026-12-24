/**
 * Replays of real desktop effort runs (EFFORT-DESIGN.md §7, the TS half of the replay device). The effort host runs on the
 * real scope host (its requestId and observation rules included); a fake Control answers each input with the receipt the
 * live run got. Sources: docs/claude/computer-use.md and the 12-13..12-15 run notes. A run that went through a helper job is
 * replayed on the direct path (the same action code without the job wrapper), and its comment says so.
 */
import {expect,test} from 'bun:test';
import {generateKeyPairSync,sign} from 'node:crypto';
import {ComputerCallerRegistry} from '../src/computerUseCaller';
import {ComputerUseEffort} from '../src/computerUseEffort';
import {ComputerUseRecovery} from '../src/computerUseRecovery';
import {computerScopeApprovalBytes} from '../src/computerUseScopeApproval';
import {ComputerUseScopeHost} from '../src/computerUseScopeHost';
import {COMPUTER_USE_SCOPE_OPERATIONS,COMPUTER_USE_SCOPE_PERMISSIONS} from '../src/computerUseScopeProtocol';

const CODEX='com.openai.codex',PASEO='sh.paseo.desktop',HERMES='com.nousresearch.hermes',ITERM='com.googlecode.iterm2';
const JPEG=Buffer.from([0xff,0xd8,0xff,0xd9]).toString('base64');
const display={id:'display_1',originX:0,originY:0,width:1728,height:1117,scale:2,rotation:0};
const owner={pid:912,start:'100001'},conversation='Replay conversation';
/** What Control answers for one input: a receipt state, or a guard refusal with its check. */
type Outcome='dispatched-unverified'|'confirmed'|{refused:string};
type Screen={model:string;effort:string;pickerOpen:boolean;running?:boolean;notice?:string};

/** One whole-Mac grant on the real scope host, and a Control that answers inputs from `script` (else dispatched-unverified). */
async function replay(target:string,options:{front?:string}={}){
  let now=Date.now(),front=options.front??target,snapshots=0,pending:any;
  const script:Outcome[]=[],inputs:any[]=[];
  const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=pair.publicKey.export({format:'jwk'});
  const point=Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]);
  const operations=[...COMPUTER_USE_SCOPE_OPERATIONS,'scope-act'];
  const apps=[{id:'app_target',name:'Target',bundleId:target},{id:'app_iterm',name:'iTerm',bundleId:ITERM}];
  const channel={available:true,dispose(){},retire(){},async request(body:any):Promise<any>{
    switch(body.operation){
      case 'scope-status':return {success:true,scopeProtocolVersion:2,operations,accessibility:true,screenRecording:true,secureInput:false,owner};
      case 'scope-request-approval':pending={...body,owner};return {success:true,state:'pending'};
      case 'scope-approval-status':{
        const payload={version:2 as const,approvalId:pending.approvalId,scope:pending.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS],
          caller:pending.caller,owner:pending.owner,issuedAt:now,expiresAt:pending.expiresAt};
        return {success:true,state:'approved',approval:{...payload,signature:sign('sha256',computerScopeApprovalBytes(payload),pair.privateKey).toString('base64')},
          helperPublicKey:point.toString('base64')};
      }
      case 'scope-open-grant':return {success:true,bound:true,grant:'b'.repeat(32),expiresAt:now+590000,scopeProtocolVersion:2,operations,
        scope:body.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS]};
      case 'scope-observe':{
        const shown=apps.find(a=>a.bundleId===front)!;
        return {success:true,snapshotId:'snap_'+(++snapshots),scope:{kind:'desktop'},displays:[display],applications:apps,
          foreground:{applicationId:shown.id,bundleId:shown.bundleId,pid:shown.id==='app_target'?700:701,processStart:'700001'},
          ...(body.elements===true?{elementsApplicationId:'app_target',elements:[]}:{})};
      }
      case 'scope-capture':return {success:true,displayId:display.id,mediaType:'image/jpeg',data:JPEG,width:1280,height:827,
        displayWidth:display.width,displayHeight:display.height,originX:0,originY:0};
      case 'scope-focus-app':inputs.push(body);front=target;return {success:true,receipt:{requestId:body.requestId,state:'dispatched-unverified'}};
      case 'scope-click':case 'scope-key':{
        inputs.push(body);const next=script.shift()??'dispatched-unverified';
        return typeof next==='string'?{success:true,receipt:{requestId:body.requestId,state:next}}
          :{success:true,receipt:{requestId:body.requestId,state:'refused',reason:'guard-refused',guardReason:next.refused}};
      }
    }
    throw Error('unexpected Control call '+body.operation);
  }};
  const recovery=new ComputerUseRecovery(':memory:');
  const registry=new ComputerCallerRegistry(),identity=registry.authenticate(registry.issue({sessionId:'mcp_replay_session',lane:'connection'}))!;
  const scope=new ComputerUseScopeHost(channel as any,recovery,()=>now,async()=>({state:'known',bundleIds:[ITERM]}));
  await scope.requestApproval(identity,'replay_connection',{kind:'desktop'},'replay');
  if((await scope.agentStatus(identity)).grants.length!==1)throw Error('replay grant missing');
  const effort=new ComputerUseEffort(()=>now,true);
  // As src/computerUseRuntime.ts wires it: every scope answer is a success; a refusal is a thrown error.
  const call=async(request:Record<string,any>)=>({success:true,...await scope.agent(identity,request)});
  const send=(body:Record<string,unknown>):Promise<any>=>effort.agent('controller_replay',body,call);
  const screenOf=(s:Screen)=>({conversation,composerEmpty:true,...s});
  const action=(taskId:string,a:Record<string,unknown>,screen?:Screen)=>send({operation:'effort-action',taskId,action:a,...(screen?{screen:screenOf(screen)}:{})});
  return {send,script,inputs,
    begin:(requestId:string,phase:string,context:string)=>send({operation:'effort-boundary',requestId,phase,context,bundleId:target,conversation}),
    observe:(taskId:string)=>send({operation:'effort-observe',taskId}),
    report:(taskId:string,seen:any,screen:Screen,finish=false)=>send({operation:'effort-report',taskId,observationId:seen.observationId,finish,...screenOf(screen)}),
    click:(taskId:string,seen:any,requestId:string,x:number,y:number,extra:Record<string,unknown>={},screen?:Screen)=>action(taskId,
      {operation:'click',requestId,observationId:seen.observationId,displayId:display.id,x,y,button:'left',clickCount:1,...extra},screen),
    key:(taskId:string,seen:any,requestId:string,key:string,screen?:Screen)=>action(taskId,
      {operation:'key',key,modifiers:[],requestId,observationId:seen.observationId},screen),
    focus:(taskId:string,seen:any,requestId:string)=>action(taskId,{operation:'focus-app',requestId,observationId:seen.observationId,applicationId:'app_target'}),
    task:async(taskId:string)=>(await send({operation:'effort-receipt',taskId})).task,
    advance:(ms:number)=>{now+=ms;},
    close(){scope.dispose();recovery.close();}};
}
const message=(p:Promise<unknown>)=>p.then(()=>'',(e:Error)=>e.message);

test('v4327: a click 23 s after its observation is refused before Control, and the phase goes on after a fresh look',async()=>{
  // 2026-12-13 15:55 (v4327, Codex, host job ej_ad8e83cb; replayed on the direct path): requested medium on GPT-6.2 Sol · High.
  // The first click lacked displayId (a shape error); the second came 23 s after its observation, was refused as stale, and
  // the job ended. f80625956 refuses an old observation in the effort host, before anything is sent.
  const r=await replay(CODEX),id='v4327_phase_01';
  try{
    let seen=await r.begin(id,'implementation','구현');
    expect(seen.task.requested).toBe('medium');
    const sol={model:'GPT-6.2 Sol',effort:'High',pickerOpen:false};
    await r.report(id,seen,sol);
    await expect(r.send({operation:'effort-action',taskId:id,action:{operation:'click',requestId:'v4327_open_01',observationId:seen.observationId,
      x:856,y:814,button:'left',clickCount:1}})).rejects.toThrow();
    r.advance(23000);
    await expect(r.click(id,seen,'v4327_open_01',856,814)).rejects.toThrow();
    expect(r.inputs).toHaveLength(0);
    expect(await r.task(id)).toMatchObject({state:'observing',actions:0});
    seen=await r.observe(id);await r.report(id,seen,sol);
    await r.click(id,seen,'v4327_open_01',856,814);
    seen=await r.observe(id);await r.report(id,seen,{...sol,pickerOpen:true});
    await r.key(id,seen,'v4327_left_02','ArrowLeft');
    seen=await r.observe(id);await r.report(id,seen,{model:'GPT-6.2 Sol',effort:'Medium',pickerOpen:true});
    await r.key(id,seen,'v4327_escape_03','Escape');
    seen=await r.observe(id);
    const done=await r.report(id,seen,{model:'GPT-6.2 Sol',effort:'Medium',pickerOpen:false},true);
    expect(done.task).toMatchObject({state:'screen-observed',actions:3});
    expect(r.inputs.map(i=>i.operation)).toEqual(['scope-click','scope-key','scope-key']);
  }finally{r.close();}
});

test('v4343: a target-changed receipt goes back to observing, and the click on a fresh look opens the picker',async()=>{
  // 2026-12-13 19:08 and 19:20 (v4343, Codex, helper jobs ej_d10886 and ej_35cc26; replayed on the direct path as one phase):
  // the open-picker click came back refused · target-changed and the job held; the same click on a fresh observation opened
  // the picker, then ArrowLeft → Medium → Escape → screen-observed.
  const r=await replay(CODEX),id='v4343_phase_01';
  try{
    let seen=await r.begin(id,'implementation','구현');
    const high={model:'GPT-6.2 Sol',effort:'High',pickerOpen:false};
    await r.report(id,seen,high);
    r.script.push({refused:'target-changed'});
    await expect(r.click(id,seen,'v4343_open_01',856,814)).rejects.toThrow('관찰 뒤에 화면이 바뀌어');
    expect(await r.task(id)).toMatchObject({state:'observing',actions:0});
    seen=await r.observe(id);await r.report(id,seen,high);
    await r.click(id,seen,'v4343_open_02',856,814);
    seen=await r.observe(id);await r.report(id,seen,{...high,pickerOpen:true});
    await r.key(id,seen,'v4343_left_03','ArrowLeft');
    seen=await r.observe(id);await r.report(id,seen,{model:'GPT-6.2 Sol',effort:'Medium',pickerOpen:true});
    await r.key(id,seen,'v4343_escape_04','Escape');
    seen=await r.observe(id);
    const done=await r.report(id,seen,{model:'GPT-6.2 Sol',effort:'Medium',pickerOpen:false},true);
    expect(done.task).toMatchObject({state:'screen-observed',actions:3});
    expect(r.inputs).toHaveLength(4);
  }finally{r.close();}
});

test('v4391/v4396: Paseo ignores two Accessibility presses; the real pointer opens the picker and the phase finishes',async()=>{
  // 2026-12-14 (v4391, Paseo, s4391-bnd-paseo-self-03): two axOnly clicks on 「Medium」 at (922,1014) came back
  // dispatched-unverified, the picker never opened, and the phase held unsupported-picker. v4396: pointer:true opened it and
  // High was picked (2 actions). Replayed as one phase: the two presses, then the two pointer clicks.
  const r=await replay(PASEO),id='v4391_phase_03';
  try{
    let seen=await r.begin(id,'planning','설계');
    expect(seen.task.requested).toBe('high');
    const medium={model:'Haiku 5.5',effort:'Medium',pickerOpen:false};
    await r.report(id,seen,medium);
    for(const n of [1,2]){
      const pressed=await r.click(id,seen,`v4391_press_0${n}`,922,1014,{axOnly:true});
      expect(pressed.receipt.state).toBe('dispatched-unverified');
      expect(pressed.guidance).toContain('pointer:true');
      seen=await r.observe(id);await r.report(id,seen,medium);
    }
    const opened=await r.click(id,seen,'v4396_open_01',922,1014,{pointer:true});
    expect(opened.guidance??'').not.toContain('pointer:true');
    seen=await r.observe(id);await r.report(id,seen,{...medium,pickerOpen:true});
    await r.click(id,seen,'v4396_high_02',922,900,{pointer:true});
    seen=await r.observe(id);
    const done=await r.report(id,seen,{model:'Haiku 5.5',effort:'High',pickerOpen:false},true);
    expect(done.task).toMatchObject({state:'screen-observed',actions:4});
    expect(r.inputs.map(i=>[i.axOnly===true,i.pointer===true])).toEqual([[true,false],[true,false],[false,true],[false,true]]);
  }finally{r.close();}
});

test('v4440: Hermes ignores a pick while it answers; the same pick with a new requestId after the reply lands',async()=>{
  // 2026-12-15 06:19–06:21 (v4440, Hermes, s4440_herm_impl04, direct): Low → Medium during a 1–400 reply. Hermes showed
  // 「Model option update failed」 and the check stayed Low. The notice was reported; after the reply ended Medium was picked
  // again with a new requestId → 「Med」, Escape, finish (4 actions).
  const r=await replay(HERMES),id='s4440_herm_impl04';
  try{
    let seen=await r.begin(id,'implementation','구현');
    expect(seen.task.requested).toBe('medium');
    const low={model:'Sonnet 5.5',effort:'Low',pickerOpen:false,running:true};
    await r.report(id,seen,low);
    await r.click(id,seen,'v4440_open_01',700,900,{axOnly:true});
    seen=await r.observe(id);await r.report(id,seen,{...low,pickerOpen:true});
    await r.click(id,seen,'v4440_med_02',700,850,{axOnly:true});
    seen=await r.observe(id);
    const ignored=await r.report(id,seen,{...low,pickerOpen:true,notice:'Model option update failed'});
    expect(ignored.task).toMatchObject({state:'changing',actions:2});
    seen=await r.observe(id);await r.report(id,seen,{...low,pickerOpen:true,running:false});
    await r.click(id,seen,'v4440_med_03',700,850,{axOnly:true});
    seen=await r.observe(id);await r.report(id,seen,{model:'Sonnet 5.5',effort:'Med',pickerOpen:true,running:false});
    await r.key(id,seen,'v4440_escape_04','Escape');
    seen=await r.observe(id);
    const done=await r.report(id,seen,{model:'Sonnet 5.5',effort:'Med',pickerOpen:false,running:false},true);
    expect(done.task).toMatchObject({state:'screen-observed',actions:4});
    expect(r.inputs).toHaveLength(4);
  }finally{r.close();}
});

test('v4444: after target-changed, the helper\'s report and click on the same observation and requestId send nothing',async()=>{
  // 2026-12-15 07:53–08:00 (v4444, Paseo, helper jobs impl_12/13; replayed on the direct path): the open-picker click came back
  // refused · target-changed (Control's own outline windows in the overlay check; fixed in bf8fb45b5). On retry the helper did
  // not observe again: it sent the report and the click again with the same observationId and requestId (design §5.2: the
  // answer now names Control's check).
  const r=await replay(PASEO),id='s4444_paseo_impl_12';
  try{
    const seen=await r.begin(id,'handoff','완료 보고');
    expect(seen.task.requested).toBe('low');
    const high={model:'Haiku 5.5',effort:'High',pickerOpen:false};
    await r.report(id,seen,high);
    r.script.push({refused:'target-changed'});
    const moved=await message(r.click(id,seen,'v4444_open_01',922,1014,{pointer:true}));
    expect(moved).toContain('관찰 뒤에 화면이 바뀌어');
    expect(moved).toContain('target-changed');
    await expect(r.report(id,seen,high)).rejects.toThrow();
    await expect(r.click(id,seen,'v4444_open_01',922,1014,{pointer:true})).rejects.toThrow();
    expect(r.inputs).toHaveLength(1);
    expect(await r.task(id)).toMatchObject({state:'observing',actions:0});
  }finally{r.close();}
});

test('v4444 (against the new guidance): the same requestId on a fresh observation after target-changed is refused before Control and holds the phase',async()=>{
  // Derived from the record above: told to observe again, the helper observes but keeps the requestId it reused in v4444,
  // although MOVED_OBSERVATION says to choose a new one. The refused click spent that requestId (the scope host keeps its
  // receipt), so the same id on a new observation is refused before Control: nothing is sent, and the phase is held like a
  // native refusal (src/computerUseEffort.ts, the notDispatched branch) instead of going back to observing.
  // v4453 below reuses an id after a stale refusal (no receipt was kept) and finishes.
  const r=await replay(PASEO),id='s4444_paseo_impl_13';
  try{
    let seen=await r.begin(id,'handoff','완료 보고');
    const high={model:'Haiku 5.5',effort:'High',pickerOpen:false};
    await r.report(id,seen,high);
    r.script.push({refused:'target-changed'});
    await expect(r.click(id,seen,'v4444_open_01',922,1014,{pointer:true})).rejects.toThrow('관찰 뒤에 화면이 바뀌어');
    seen=await r.observe(id);await r.report(id,seen,high);
    const again=await message(r.click(id,seen,'v4444_open_01',922,1014,{pointer:true}));
    expect(r.inputs).toHaveLength(1);
    const after=await r.task(id);
    expect(again).toContain('같은 요청 ID의 내용이 달라졌습니다');
    expect({state:after.state,reason:after.reason}).toMatchObject({state:'held',reason:'native-refused'});
  }finally{r.close();}
});

test('v4453: one stale refusal, the same requestId after a fresh look, four inputs and no guard refusal',async()=>{
  // 2026-12-15 09:27–09:36 (v4453, Codex 「Reverse beacon」, s4453_codex_impl_16, direct): requested medium on GPT-6.2 Astra
  // High. focus-app, open click (856,814), ArrowLeft ×1 → Medium, Escape: 4 actions, 0 guard refusals, 1 stale-observation
  // refusal (>15 s, nothing performed, the same requestId reused after observing again). The picker stayed open about
  // 4 minutes between open and ArrowLeft and the phase did not time out. Inputs carried `screen` (observe → input).
  const r=await replay(CODEX,{front:ITERM}),id='s4453_codex_impl_16';
  try{
    let seen=await r.begin(id,'implementation','구현');
    expect(seen.task.requested).toBe('medium');
    await r.focus(id,seen,'v4453_focus_01');
    seen=await r.observe(id);
    const astra={model:'GPT-6.2 Astra',effort:'High',pickerOpen:false};
    await r.click(id,seen,'v4453_open_02',856,814,{},astra);
    r.advance(240000);
    seen=await r.observe(id);
    r.advance(16000);
    await expect(r.key(id,seen,'v4453_left_03','ArrowLeft',{...astra,pickerOpen:true})).rejects.toThrow();
    expect(r.inputs).toHaveLength(2);
    seen=await r.observe(id);
    await r.key(id,seen,'v4453_left_03','ArrowLeft',{...astra,pickerOpen:true});
    seen=await r.observe(id);
    await r.key(id,seen,'v4453_escape_04','Escape',{model:'GPT-6.2 Astra',effort:'Medium',pickerOpen:true});
    seen=await r.observe(id);
    const done=await r.report(id,seen,{model:'GPT-6.2 Astra',effort:'Medium',pickerOpen:false},true);
    expect(done.task).toMatchObject({state:'screen-observed',actions:4});
    expect(r.inputs.map(i=>i.operation)).toEqual(['scope-focus-app','scope-click','scope-key','scope-key']);
    expect(r.inputs.filter(i=>i.requestId==='v4453_left_03')).toHaveLength(1);
  }finally{r.close();}
});
