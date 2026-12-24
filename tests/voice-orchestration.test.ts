import {afterEach,expect,test} from 'bun:test';
import {appendFileSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {watchLiveReceiptFile} from '../src/liveDesktopComposer';
import {remoteVoiceTransport} from '../src/voiceSessionClient';
import {LiveExternalInputBlocked} from '../src/liveExternalInput';
import {isEffortVoiceDraft,isExternalVoiceDraft,isPaseoLaunchVoiceDraft,normalizeVoiceResponse} from '../src/voiceSessionProtocol';
import type {PaseoLaunchRequest} from '../src/paseoLaunchProtocol';
import type {VoiceEffortReceipt} from '../src/voiceSessionHost';
import type {MobileAgentRow} from '../src/mobileAgents';
import {createMobileAgentsHost} from '../src/mobileAgentsHost';
import type {PaseoLiveSession} from '../src/livePaseoDesktop';
import {OPS,VIBE,VIBE2,HERMES,authority,request,voiceWorld,output,until,call} from './fixtures/voice-world';

/**
 * The whole voice orchestration path with only the speech provider scripted (tests/fixtures/voice-world.ts).
 * The OPS workroom runs on Antigravity; the project delegate on Claude.
 */
const cleanup:(()=>Promise<void>|void)[]=[];
afterEach(async()=>{for(const step of cleanup.splice(0).reverse())await step();});
const world=()=>voiceWorld(cleanup);

test.each(['created','requires-action','unconfirmed'] as const)('a paired voice desk submits a remote Paseo request once after confirmation (%s)',async(outcome)=>{
  const route={serverId:'srv_paseo_fixture',registrationId:'fixture-host-three',workspaceId:'wks_fixture_three'};
  const requests:PaseoLaunchRequest[]=[];
  const desktopFailures:string[]=[];
  let resultState:'needs-attention'|'running'|'completed'=outcome==='requires-action'?'needs-attention':'running';
  let release!:()=>void;
  const pause=new Promise<void>(resolve=>{release=resolve;});
  const receipts=new Map<string,string>();
  const w=await voiceWorld(cleanup,{
    reportFailure:area=>desktopFailures.push(area),
    recoverPaseoVoiceRoute:(requestId,scope)=>receipts.get(requestId)===scope?{targetId:VIBE2,route}:null,
    remotePaseo:async(targetId,call,active,scope)=>{

    expect(targetId).toBe(VIBE2);
    expect(await active()).toBe(true);
    requests.push(call);
    if(call.operation==='list')return {routes:[{...route,name:'3호'}]};
    if(call.operation==='models')return {models:[{id:'claude-sonnet-5-5',label:'Sonnet',thinkingOptions:[{id:'low',label:'Low'}]}]};
    if(call.operation==='launch'){
      expect(scope).toMatch(/^[a-f0-9]{64}$/);
      receipts.set(call.requestId,scope!);
      await pause;
      if(outcome==='unconfirmed')return {requestId:call.requestId,state:'unconfirmed' as const};
    }
    const receipt={...route,requestId:call.requestId,state:'created' as const,agentId:'native-agent-fixture',openUrl:'paseo://fixture',
      requiresAction:outcome==='requires-action',model:'claude-sonnet-5-5',effort:'low'};
    if(call.operation==='result'){
      if(resultState==='completed')return {...receipt,resultState,completed:true,output:'실제 원격 응답'};
      return {...receipt,requiresAction:resultState==='needs-attention',resultState,completed:false};
    }
    return receipt;
  }});
  const phone={owner:'paseo-voice-phone',allowedTargets:new Set([OPS,VIBE2]),remoteOpsAllowed:true,active:()=>true};
  const voice=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),phone)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),phone);
  const voiceState=(includeFailureAreas=true)=>w.host.perform(request('state',{sessionId:voice,includeActivity:true,...(includeFailureAreas?{includeFailureAreas:true}:{})}),phone);
  await voiceState();
  expect(await call(w.provider,'list_paseo_workspaces',{targetId:VIBE2})).toMatchObject({routes:[route]});
  expect(await call(w.provider,'list_paseo_models',{targetId:VIBE2,...route,provider:'claude'})).toMatchObject({models:[{id:'claude-sonnet-5-5'}]});
  const args={targetId:VIBE2,...route,provider:'claude',model:'auto',effort:'auto',text:'회의 결과를 확인해 줘'};
  expect(await call(w.provider,'prepare_paseo_launch',{...args,workspaceId:'wks_unlinked'})).toHaveProperty('error');
  const staged=await call(w.provider,'prepare_paseo_launch',args);
  expect(staged).toMatchObject({state:'awaiting-user',remoteRequest:route});
  expect(await call(w.provider,'send_prepared_instruction',{})).toHaveProperty('error');
  expect(requests.filter(r=>r.operation==='launch')).toHaveLength(0);
  const draft=(await voiceState()).session!.draft!;
  expect(isPaseoLaunchVoiceDraft(draft.id)).toBe(true);
  expect(draft.label).toContain('3호');
  const user= request('submit',{sessionId:voice,draftId:draft.id,text:draft.text,inputReady:true});
  const first=await w.host.perform(user,phone);
  expect(first.session?.notice).toContain('원격 작업 시작을 확인 중');
  expect(normalizeVoiceResponse(first).session?.notice).toContain(staged.remoteRequest.requestId);
  expect(await w.host.perform(user,phone)).toEqual(first);
  await until(()=>requests.some(r=>r.operation==='launch'),'Paseo submission started');
  expect(requests.filter(r=>r.operation==='launch')).toEqual([expect.objectContaining({...route,provider:'claude',
    model:'auto',effort:'auto',instruction:draft.text,requestId:staged.remoteRequest.requestId})]);
  release();
  const wanted=outcome!=='unconfirmed'?'"state":"paseo-started"':'"state":"unknown"';
  const reported=()=>w.provider.outputs.flatMap(event=>event.item?.content??[]).find(part=>part.text?.includes(wanted))?.text;
  await until(()=>!!reported(),'the original Paseo outcome');
  expect(reported()).toContain('"completed":false');
  const receiptState=await voiceState();
  const notice=receiptState.session?.notice;
  expect(receiptState.activity).not.toContain('instruction-running');
  expect(receiptState.activity?.includes('instruction-accepted')).toBe(outcome!=='unconfirmed');
  if(outcome==='unconfirmed'){
    expect(notice).toContain('원격 시작 미확인');
    expect(notice).not.toContain('실행 설정');
  }else{
    expect(notice).toContain('실행 설정 claude-sonnet-5-5 / low');
    expect(notice?.includes('승인 대기')).toBe(outcome==='requires-action');
    expect(reported()).toContain('"configurationRuntime":{"model":"claude-sonnet-5-5","effort":"low"}');
  }
  expect(await call(w.provider,'read_paseo_launch_receipt',{requestId:'another-request'})).toHaveProperty('error');
  expect(await call(w.provider,'read_paseo_launch_receipt',{requestId:staged.remoteRequest.requestId})).toMatchObject({state:'created',...route});
  expect(await call(w.provider,'read_paseo_launch_result',{requestId:'another-request'})).toHaveProperty('error');
  expect((await voiceState()).failureAreas).toContain('voice-result');
  expect(desktopFailures).toEqual([]);
  expect((await voiceState(false)).failureAreas).toBeUndefined();
  expect((await voiceState()).failureAreas).toEqual([]);
  const originalRequest=staged.remoteRequest.requestId;
  if(resultState==='needs-attention'){
    expect(await call(w.provider,'read_paseo_launch_result',{requestId:originalRequest})).toMatchObject({resultState:'needs-attention',completed:false});
    expect((await voiceState()).activity).not.toContain('instruction-running');
  }
  resultState='running';
  expect(await call(w.provider,'read_paseo_launch_result',{requestId:originalRequest})).toMatchObject({resultState:'running',completed:false});
  expect((await voiceState()).activity).toContain('instruction-running');
  expect((await voiceState()).activity).not.toContain('result-completed');
  resultState='completed';
  expect(await call(w.provider,'read_paseo_launch_result',{requestId:staged.remoteRequest.requestId})).toMatchObject({
    state:'created',resultState:'completed',completed:true,output:'실제 원격 응답',...route});
  expect((await voiceState()).activity).toContain('result-completed');
  await w.host.perform(request('stop',{sessionId:voice}),phone);
  const reconnect=async(caller:typeof phone)=>{
    const id=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),caller)).session!.id;
    await w.host.perform(request('connect',{sessionId:id,sdp:'v=0'}),caller);
    return id;
  };
  const original={requestId:staged.remoteRequest.requestId};
  const oldRef='a'.repeat(64);
  const connected=await reconnect(phone);
  expect(await call(w.provider,'answer_paseo_question',{...original,questionRef:oldRef,selections:[1]})).toHaveProperty('error');
  expect(await call(w.provider,'read_paseo_launch_result',original)).toMatchObject({
    state:'created',resultState:'completed',completed:true,output:'실제 원격 응답',...route});
  await w.host.perform(request('stop',{sessionId:connected}),phone);
  const callerWithDifferentOwner={...phone,owner:'other-paired-phone'};
  const insufficientScope={...phone,allowedTargets:new Set([OPS])};
  const executions=requests.length;
  for(const caller of [callerWithDifferentOwner,insufficientScope]){
    const id=await reconnect(caller);
    expect(await call(w.provider,'read_paseo_launch_result',original)).toHaveProperty('error');
    await w.host.perform(request('stop',{sessionId:id}),caller);
  }
  expect(requests).toHaveLength(executions);
  expect(requests.filter(r=>r.operation==='launch')).toHaveLength(1);
  expect(desktopFailures).toEqual([]);
},30000);

test('a paired voice session without its remote-OPS grant cannot list or stage a remote Paseo launch',async()=>{
  let attempts=0;
  const w=await voiceWorld(cleanup,{remotePaseo:async()=>{attempts++;return {routes:[]};}});
  const phone={owner:'voice-without-remote-grant',allowedTargets:new Set([OPS,VIBE2]),active:()=>true};
  const voice=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),phone)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),phone);
  expect(await call(w.provider,'list_paseo_workspaces',{targetId:VIBE2})).toHaveProperty('error');
  expect(await call(w.provider,'prepare_paseo_launch',{targetId:VIBE2})).toHaveProperty('error');
  expect(attempts).toBe(0);
});

test('a paired voice session can answer only the original Paseo question it read',async()=>{
  const route={serverId:'srv_paseo_fixture',registrationId:'fixture-host-three',workspaceId:'wks_fixture_three'};
  const questionRef='a'.repeat(64),answers:PaseoLaunchRequest[]=[];
  let resultFailed=false,questionOptions=['Table','List'];
  const w=await voiceWorld(cleanup,{remotePaseo:async(_project,request)=>{
    if(request.operation==='list')return {routes:[{...route,name:'3호'}]};
    if(request.operation==='models')return {models:[]};
    const receipt={...route,requestId:request.requestId,state:'created' as const,agentId:'native-agent-fixture',openUrl:'paseo://fixture',requiresAction:true,planMode:true as const};
    if(request.operation==='result'&&resultFailed)return {...receipt,resultState:'failed' as const,completed:false};
    if(request.operation==='result')return {...receipt,resultState:'needs-attention' as const,completed:false,
      output:'token: fixture-private',questionRef,questions:[{question:'Which format?',options:questionOptions}]};
    if(request.operation==='answer'){answers.push(request);return {...receipt,state:'answered' as const,completed:false};}
    if(request.operation==='launch')expect(request).toMatchObject({provider:'codex',planMode:true});
    return receipt;
  }});
  const phone={owner:'paseo-voice-question-phone',allowedTargets:new Set([OPS,VIBE2]),remoteOpsAllowed:true,active:()=>true};
  const voice=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),phone)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),phone);
  let diagnosticsEnabled=false;
  const reported:string[]=[];
  const remote=remoteVoiceTransport(async message=>({kind:'workspace',action:'voice',voice:await w.host.perform(message.workspace.voice!,phone)}),
    OPS,area=>reported.push(area),()=>diagnosticsEnabled);
  const poll=()=>remote({action:'state',requestId:crypto.randomUUID(),sessionId:voice});
  const staged=await call(w.provider,'prepare_paseo_launch',{targetId:VIBE2,...route,provider:'codex',model:'auto',planMode:true,text:'계획 모드로 열고 원하는 형식을 물어봐 줘'});
  const {requestId}=staged.remoteRequest;
  const draft=(await w.host.perform(request('state',{sessionId:voice}),phone)).session!.draft!;
  expect(draft.label).toContain('codex 계획 모드');
  await w.host.perform(request('submit',{sessionId:voice,draftId:draft.id,text:draft.text,inputReady:true}),phone);
  await until(()=>JSON.stringify(w.provider.outputs).includes('paseo-started'),'original launch receipt');
  const answer={requestId,questionRef,selections:[2]};
  expect(await call(w.provider,'answer_paseo_question',answer)).toHaveProperty('error');
  expect(await poll()).not.toHaveProperty('failureAreas');
  diagnosticsEnabled=true;
  expect(await poll()).toMatchObject({failureAreas:[]});
  expect(await call(w.provider,'read_paseo_launch_result',{requestId})).toMatchObject({
    output:'token: [redacted]',questionRef,questions:[{question:'Which format?',options:['Table','List']}],
  });
  questionOptions=['token: first','token: second'];
  expect(await call(w.provider,'read_paseo_launch_result',{requestId})).toMatchObject({state:'needs-attention',completed:false});
  expect(await poll()).toMatchObject({failureAreas:['voice-option']});
  expect(await call(w.provider,'answer_paseo_question',answer)).toHaveProperty('error');
  expect(answers).toEqual([]);
  questionOptions=['Table','List'];
  await call(w.provider,'read_paseo_launch_result',{requestId});
  expect(await call(w.provider,'answer_paseo_question',{...answer,questionRef:'b'.repeat(64)})).toHaveProperty('error');
  expect(await poll()).toMatchObject({failureAreas:['voice-option']});
  await poll();
  expect(reported).toEqual(['voice-option']);
  expect(await call(w.provider,'answer_paseo_question',answer)).toMatchObject({state:'answered',completed:false});
  expect(answers).toEqual([{operation:'answer',...route,...answer}]);
  resultFailed=true;
  expect(await call(w.provider,'read_paseo_launch_result',{requestId})).toMatchObject({resultState:'failed'});
  expect(await poll()).toMatchObject({failureAreas:['voice-option','voice-result']});
  expect(reported).toEqual(['voice-option','voice-result']);
});

test('a replayed Live @ instruction starts one Codex workroom with the automatic model and effort',async()=>{
  const w=await voiceWorld(cleanup,{codexCatalogModel:'gpt-6.2-sol'});
  const voice=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),authority)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),authority);
  const text='Investigate a deadlock';
  const say=request('say',{sessionId:voice,route:VIBE2,text});
  const [first,replay]=await Promise.all([w.host.perform(say,authority),w.host.perform(say,authority)]);
  expect(first.session?.notice).toContain('첫 지시 실행 확인 대기');
  expect(replay).toEqual(first);
  expect(await w.host.perform(say,authority)).toEqual(first);
  await expect(w.host.perform({...say,text:'Another instruction'},authority)).rejects.toThrow('같은 요청 ID');
  const rooms=(await w.terminal.perform({operation:'list',requestId:crypto.randomUUID()})).sessions??[];
  expect(rooms).toEqual([expect.objectContaining({agent:'codex',targetId:VIBE2,state:'running'})]);
  await until(async()=>(await output(w.terminal,rooms[0]!.id)).includes('READY:codex'),'Codex to start');
  const transcript=await output(w.terminal,rooms[0]!.id);
  expect(transcript).toContain('-m gpt-6.2-astra');
  expect(transcript).toContain('model_reasoning_effort="high"');
  expect(transcript.match(/Investigate a deadlock/g)).toHaveLength(1);
  expect(transcript).not.toContain('GOT:');
});

test('a paired phone continues a running Codex conversation after automatic model selection and sends one typed instruction',async()=>{
  const conversation='019ed700-c0de-7c0d-8000-000000000042';
  const w=await voiceWorld(cleanup,{codexCatalogModel:'gpt-6.2-sol',codexConversation:conversation});
  const room=(await w.terminal.perform({operation:'start',requestId:crypto.randomUUID(),targetId:VIBE2,agent:'codex',cols:100,rows:28})).session!;
  await until(async()=>(await output(w.terminal,room.id)).includes('gpt-6.2-sol medium'),'Codex idle screen');
  const waitForIdle=async(sessionId:string)=>until(async()=>{
    await w.settleWorkroom();
    const state=w.terminal.activitySnapshot().find(row=>row.sessionId===sessionId)?.state;
    return state==='idle'||state==='turn-finished';
  },'the idle Codex composer',2500);
  await waitForIdle(room.id);
  const phone={owner:'remote-codex-phone',allowedTargets:new Set([VIBE2]),active:()=>true};
  const voice=(await w.host.perform(request('prepare',{target:{kind:'workroom',targetId:VIBE2,sessionId:room.id},mode:'conversation',consent:true}),phone)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),phone);
  const say=request('say',{sessionId:voice,text:'Investigate a deadlock'});
  const [first,replay]=await Promise.all([w.host.perform(say,phone),w.host.perform(say,phone)]);
  expect(replay).toEqual(first);
  await until(async()=>(await w.host.perform(request('state',{sessionId:voice}),phone)).session?.notice.includes('gpt-6.2-astra / high')===true,'the model and input receipt');
  const state=(await w.host.perform(request('state',{sessionId:voice}),phone)).session!;
  const resumed=w.terminal.continuationOf(room.id)!;
  expect(state.activeTarget).toMatchObject({kind:'workroom',targetId:VIBE2,sessionId:resumed,agent:'codex'});
  await until(async()=>(await output(w.terminal,resumed)).includes('GOT:codex:Investigate a deadlock'),'the original conversation input');
  const transcript=await output(w.terminal,resumed);
  expect(transcript).toContain(`resume ${conversation}`);
  expect(transcript.match(/GOT:codex:Investigate a deadlock/g)).toHaveLength(1);
  expect(await output(w.terminal,room.id)).not.toContain('GOT:');
  await waitForIdle(resumed);
  await w.host.perform(request('say',{sessionId:voice,text:'Fix the typo'}),phone);
  await until(async()=>(await w.host.perform(request('state',{sessionId:voice}),phone)).session?.notice.includes('gpt-6.2-sol / low')===true,'the next automatic pair');
  const followup=w.terminal.continuationOf(resumed)!;
  await until(async()=>(await output(w.terminal,followup)).includes('GOT:codex:Fix the typo'),'the follow-up input');
  expect(await output(w.terminal,followup)).toContain(`resume ${conversation}`);
});

test('Live shows a successful in-place model change in its original Workroom conversation',async()=>{
  const conversation='019ed700-c0de-7c0d-8000-000000000042';
  const w=await voiceWorld(cleanup,{codexConversation:conversation});
  const room=(await w.terminal.perform({operation:'start',requestId:crypto.randomUUID(),targetId:VIBE2,agent:'hermes',cols:100,rows:28})).session!;
  await until(async()=>(await output(w.terminal,room.id)).includes('READY:hermes'),'the original Hermes composer');
  const submit=w.terminal.submitReviewed.bind(w.terminal);
  w.terminal.submitReviewed=async(...args)=>{
    expect(args[1]).toBe(room.id);
    await submit(...args);
    return {previousModel:'claude-opus-5-5',model:'claude-sonnet-5-5',previousEffort:'high',effort:'low',
      appliesFrom:'next-request',verification:'cli-screen',nextRequestWritten:true};
  };
  const phone={owner:'remote-hermes-phone',allowedTargets:new Set([VIBE2]),active:()=>true};
  const voice=(await w.host.perform(request('prepare',{target:{kind:'workroom',targetId:VIBE2,sessionId:room.id},mode:'conversation',consent:true}),phone)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),phone);
  const say=request('say',{sessionId:voice,text:'Fix the typo'});
  await w.host.perform(say,phone);
  await until(async()=>(await w.host.perform(request('state',{sessionId:voice}),phone)).session?.notice.includes('claude-opus-5-5 / high → claude-sonnet-5-5 / low')===true,'the inline change receipt');
  const state=(await w.host.perform(request('state',{sessionId:voice}),phone)).session!;
  expect(state.notice).toContain('이번 요청부터 · CLI 화면 확인');
  expect(state.activeTarget).toMatchObject({kind:'workroom',sessionId:room.id,agent:'hermes'});
  await until(async()=>(await output(w.terminal,room.id)).includes('GOT:hermes:Fix the typo'),'the approved Hermes input');
});

test.each(['done','held'] as const)('Live waits for the automatic pair before sending the exact approved text (%s)',async(outcome)=>{
  const ref='ag_'+'b'.repeat(32),anchor='fixture-codex-conversation';
  const sent:string[]=[],qualified:string[]=[];
  let settle!:(result:VoiceEffortReceipt)=>void;
  const wait=new Promise<VoiceEffortReceipt>(resolve=>{settle=resolve;});
  let status:VoiceEffortReceipt={state:'queued',actions:0};
  const w=await voiceWorld(cleanup,{
    agents:()=>({
      list:async()=>({rows:[{ref,kind:'external',projectId:VIBE2,project:'vibe2',agent:'codex',surface:'desktop-app',state:'idle',title:'등록 대화',branch:null,ageSeconds:7,open:'window'}]}),
      screen:async()=>({status:'unavailable',reason:'no-preview',capturedAt:new Date().toISOString()}),
      open:async()=>({status:'opened',brought:'window',screenFingerprint:null}),supportsFollowup:()=>true,
      codexEffortTarget:async(_owner,value,_grant,active)=>{expect(value).toBe(ref);return {sessionId:anchor,title:'등록 대화',active};},
      followup:async(_owner,value,_id,text,_grant,active)=>{
        expect(value).toBe(ref);expect(active()).toBe(true);sent.push(text);
        return {read:()=>({accepted:true,completed:true,output:'같은 대화 결과'})};
      },
    }),
    desktopEffort:{status:async()=>({model:'same-model',current:'medium',choices:['low','medium','high']}),queue:async()=>()=>status,
      automatic:async(_owner,_title,id,_request,text,active)=>{
        expect(id).toBe(anchor);expect(active()).toBe(true);qualified.push(text);
        return {plan:{current:{model:'Sol',modelId:'sol',effort:'medium'},selection:{model:'Astra',modelId:'astra',effort:'high'},reason:'design-review'},
          read:()=>status,wait:async()=>wait,readNext:()=>({state:'observed',source:'codex-turn-context',matches:true,
            previous:{turnId:'older',model:'sol',effort:'medium',observedAt:1},next:{turnId:'newer',model:'astra',effort:'high',observedAt:2}})};
      }},
  });
  const voice=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),authority)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),authority);
  const inventory=await call(w.provider,'list_project_agents',{kind:'external'});
  expect(inventory.agents).toEqual([expect.objectContaining({ref,control:'live-input',configuration:'control'})]);
  expect(await call(w.provider,'prepare_external_agent_instruction',{ref,text:'설계 보완'})).toMatchObject({state:'awaiting-user'});
  expect(qualified).toEqual([]);
  const draft=(await w.host.perform(request('state',{sessionId:voice}),authority)).session!.draft!;
  const submit=request('submit',{sessionId:voice,draftId:draft.id,text:'권한 설계를 검토해 줘',inputReady:true});
  const accepted=await w.host.perform(submit,authority);
  expect(accepted.session?.notice).toContain('Astra / high 확인 뒤');
  expect(await w.host.perform(submit,authority)).toEqual(accepted);
  expect(sent).toEqual([]);
  expect(qualified).toEqual(['권한 설계를 검토해 줘']);
  status={state:outcome,actions:outcome==='done'?2:0};settle(status);
  if(outcome==='done'){
    await until(()=>sent.length===1,'original Live send');
    expect(sent).toEqual(['권한 설계를 검토해 줘']);
    await until(()=>JSON.stringify(w.provider.outputs).includes('configurationRuntime'),'native model and effort readback');
  }else{
    let offered:typeof draft|undefined;
    await until(async()=>{offered=(await w.host.perform(request('state',{sessionId:voice}),authority)).session?.draft??undefined;return !!offered;},'explicit fallback draft');
    expect(sent).toEqual([]);
    await w.host.perform(request('submit',{sessionId:voice,draftId:offered!.id,text:offered!.text,inputReady:true}),authority);
    expect(sent).toEqual(['권한 설계를 검토해 줘']);
    expect(qualified).toHaveLength(1);
  }
});

test('Live uses a separate human confirmation to apply effort without sending a chat message',async()=>{
  const w=await world();
  const started=await w.terminal.perform({operation:'start',requestId:crypto.randomUUID(),targetId:VIBE2,agent:'codex',cols:100,rows:28});
  const room=started.session!;
  const view={sessionId:room.id,agent:'codex' as const,supported:true,model:'fixture-model',current:'medium',choices:['low','medium','high'] as ('low'|'medium'|'high')[],binding:'fixture',inputRevision:0};
  w.terminal.effortChoice=async(id,target)=>{expect([id,target]).toEqual([room.id,VIBE2]);return view;};
  const changes:string[]=[];
  w.terminal.chooseEffort=async change=>{
    expect(change.active?.()).toBe(true);expect(change.binding).toBe(view.binding);changes.push(change.level);
    return {outcome:'applied',requested:change.level,readback:'high',readbackFrom:'screen',view:{...view,current:'high'}};
  };
  const session=(await w.host.perform(request('prepare',{target:{kind:'workroom',targetId:VIBE2,sessionId:room.id},mode:'conversation',consent:true}),authority)).session!.id;
  await w.host.perform(request('connect',{sessionId:session,sdp:'v=0'}),authority);
  expect(await call(w.provider,'read_agent_effort',{})).toMatchObject({model:'fixture-model',current:'medium'});
  expect(await call(w.provider,'prepare_agent_effort',{level:'high'})).toMatchObject({state:'awaiting-user'});
  const draft=(await w.host.perform(request('state',{sessionId:session}),authority)).session!.draft!;
  expect(isEffortVoiceDraft(draft.id)).toBe(true);
  expect(await call(w.provider,'send_prepared_instruction',{})).toHaveProperty('error');
  expect(changes).toEqual([]);
  await expect(w.host.perform(request('submit',{sessionId:session,draftId:draft.id,text:'low',inputReady:true}),authority)).rejects.toThrow('그대로 확인');
  const apply=request('submit',{sessionId:session,draftId:draft.id,text:draft.text,inputReady:true});
  const receipt=await w.host.perform(apply,authority);
  expect(receipt.session?.notice).toContain('다음 요청부터 적용');
  expect(await w.host.perform(apply,authority)).toEqual(receipt);
  expect(changes).toEqual(['high']);
  expect(await output(w.terminal,room.id)).not.toContain('GOT:');
});

test('OPS voice requires the intended session when two matching workrooms are open',async()=>{
  const rooms:string[]=[];
  const w=await voiceWorld(cleanup,{agents:()=>({
    list:async()=>({rows:rooms.map((ref,index)=>({ref,kind:'workroom' as const,surface:'workroom' as const,
      projectId:VIBE2,project:'vibe2',agent:'codex' as const,state:'working' as const,branch:null,title:`작업 ${index+1}`,ageSeconds:1,open:'workroom' as const}))}),
    screen:async()=>{throw Error('unexpected screen request');},
    open:async()=>{throw Error('unexpected open request');},
  })});
  for(let index=0;index<2;index++){
    const start=await w.terminal.perform({operation:'start',requestId:crypto.randomUUID(),targetId:VIBE2,agent:'codex',cols:100,rows:28});
    rooms.push(start.session!.id);
  }
  const voice=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),authority)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),authority);
  const choose=await call(w.provider,'connect_project_delegate',{targetId:VIBE2,agent:'codex'});
  expect(choose).toMatchObject({state:'session-selection-required'});
  expect(choose.agents.map((item:{ref:string})=>item.ref)).toEqual(rooms);
  expect((await w.host.perform(request('state',{sessionId:voice}),authority)).session?.activeTarget?.kind).toBe('ops');
  expect(await call(w.provider,'connect_project_delegate',{targetId:VIBE2,agent:'codex',sessionId:rooms[0]}))
    .toMatchObject({state:'delegate-connected',activeTarget:{sessionId:rooms[0]}});
  await w.host.perform(request('stop',{sessionId:voice}),authority);
});

test('OPS voice sees external project agents and only sends a confirmed follow-up to the original Orca conversation',async()=>{
  const orca='ag_'+'a'.repeat(32),codex='ag_'+'b'.repeat(32);
  const sent:{ref:string;text:string}[]=[];
  const scopes:string[]=[];
  const base={kind:'external' as const,projectId:VIBE2,project:'vibe2',state:'working' as const,branch:null,title:'원래 업무',ageSeconds:7,open:'window' as const};
  const w=await voiceWorld(cleanup,{wait:async()=>{throw Error('Completed external turn should not wait for the poll timer');},agents:()=>({
    list:async(_owner,grant,kind)=>{expect(grant.has(HERMES)).toBe(false);scopes.push(kind??'all');return {rows:grant.has(VIBE2)?[
      {...base,ref:orca,agent:'claude',surface:'orca'},{...base,ref:codex,agent:'codex',surface:'desktop-app'},
    ]:[]};},
    screen:async(_owner,target)=>{expect(target.agentRef).toBe(orca);return {status:'text',lines:['최근 변경 확인','token: private-token'],capturedAt:new Date().toISOString(),truncated:false};},
    open:async()=>({status:'opened',brought:'window',screenFingerprint:'a'.repeat(64)}),
    supportsFollowup:row=>row.ref===orca,
    followup:async(_owner,ref,_requestId,text,grant,active)=>{
      expect([...grant.keys()]).toEqual([VIBE2]);expect(active()).toBe(true);sent.push({ref,text});
      return {read:()=>({accepted:true,completed:true,output:'원래 외부 에이전트의 확인된 완료 결과'})};
    },
  })});
  const remote={owner:'remote-fixture',allowedTargets:new Set([OPS,VIBE2]),active:()=>true};
  const voice=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),remote)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),remote);
  expect(w.provider.input?.instructions).toContain('list_project_agents');
  const listed=await call(w.provider,'list_project_agents',{});
  expect(listed.agents.map((row:{agent:string;activity:string})=>[row.agent,row.activity])).toEqual([['claude','recent-activity'],['codex','recent-activity']]);
  const external=await call(w.provider,'list_project_agents',{kind:'external'});
  expect(scopes).toEqual(['all','external']);
  expect(external.agents).toEqual([expect.objectContaining({ref:orca,control:'live-input',configuration:'unavailable'}),expect.objectContaining({ref:codex,control:'screen',configuration:'unavailable'})]);
  expect(await call(w.provider,'list_project_agents',{targetId:HERMES})).toHaveProperty('error');
  expect(await call(w.provider,'connect_project_delegate',{targetId:VIBE2,agent:'claude'})).toMatchObject({state:'external-session-available'});
  expect((await w.terminal.perform({operation:'list',requestId:crypto.randomUUID()})).sessions).toEqual([]);
  expect(await call(w.provider,'read_project_agent_screen',{ref:orca})).toMatchObject({output:'최근 변경 확인\ntoken: [redacted]'});
  expect(await call(w.provider,'open_project_agent',{ref:orca})).toMatchObject({state:'navigation-only',brought:'window'});
  expect(await call(w.provider,'prepare_external_agent_instruction',{ref:orca,text:'같은 테스트를 이어서 확인해줘'})).toMatchObject({state:'awaiting-user'});
  expect(sent).toEqual([]);
  expect(await call(w.provider,'send_prepared_instruction',{})).toHaveProperty('error');
  expect(sent).toEqual([]);
  const draft=normalizeVoiceResponse(await w.host.perform(request('state',{sessionId:voice}),remote)).session!.draft!;
  expect(isExternalVoiceDraft(draft.id)).toBe(true);
  await w.host.perform(request('submit',{sessionId:voice,draftId:draft.id,text:draft.text,inputReady:true}),remote);
  expect(sent).toEqual([{ref:orca,text:'같은 테스트를 이어서 확인해줘'}]);
  await until(()=>JSON.stringify(w.provider.outputs).includes('원래 외부 에이전트의 확인된 완료 결과'),'immediate external result');
  expect((await w.terminal.perform({operation:'list',requestId:crypto.randomUUID()})).sessions).toEqual([]);
});

test('a provider-named voice call selects the existing Paseo Codex without using Codex desktop settings',async()=>{
  const row:PaseoLiveSession={
    sourceAgent:'paseo',sessionId:'srv_fixture:coder',cwd:'/fixture/remote',threadTitle:'Paseo · 기존 업무',
    modelId:'gpt-5.4',modelName:null,windowSize:null,usedPercent:null,remainingPercent:null,usedTokens:null,costUsd:null,
    ageMs:500,state:'idle',clientLabel:'Paseo',surfaceKind:'desktop-app',surfaceLabel:'Paseo',surfaceDetail:'3호',
    paseo:{serverId:'srv_fixture',agentId:'coder',provider:'codex',status:'idle',
      linked:{registrationId:'host-three',workspaceId:'workspace-three',targetId:VIBE2,configuration:{model:'gpt-5.4',effort:'high'}}},
  };
  const delivered:string[]=[];
  let standalone=0;
  const agents=createMobileAgentsHost({
    inventory:async()=>({targets:[{targetId:VIBE2,cwd:'/fixture/workspace'}],sessions:[row],canonical:path=>path}),
    workrooms:async()=>({sessions:[],activity:[]}),
    branch:()=>null,navigate:async()=>({success:false}),activateApp:async()=>false,screenFingerprint:async()=>null,
    paseoDesktopConfiguration:()=>({model:'gpt-5.4',effort:'high'}),
    followupPaseo:async(_owner,{session,targetId},_id,text,allowed)=>{
      expect(targetId).toBe(VIBE2);
      expect(session.paseo.linked?.workspaceId).toBe('workspace-three');
      expect(session.paseo.agentId).toBe('coder');
      expect(allowed()).toBe(true);
      delivered.push(text);
      return {read:()=>({accepted:true,completed:true,output:'Paseo 결과 확인'})};
    },
  });
  const w=await voiceWorld(cleanup,{agents:()=>agents,desktopEffort:{
    status:async()=>{standalone++;throw Error('Unexpected standalone Codex status');},
    queue:async()=>{standalone++;throw Error('Unexpected standalone Codex queue');},
    automatic:async()=>{standalone++;throw Error('Unexpected standalone Codex effort');},
  }});
  const voice=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),authority)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),authority);
  const selected=await call(w.provider,'connect_project_delegate',{targetId:VIBE2,agent:'codex'});
  expect(selected).toMatchObject({state:'external-session-available',agents:[{agent:'codex',control:'live-input',configuration:'read-only'}]});
  const ref=selected.agents[0].ref;
  expect(await call(w.provider,'prepare_external_agent_instruction',{ref,text:'원래 Paseo 대화에서 계속해줘'})).toMatchObject({state:'awaiting-user'});
  const draft=(await w.host.perform(request('state',{sessionId:voice}),authority)).session!.draft!;
  await w.host.perform(request('submit',{sessionId:voice,draftId:draft.id,text:draft.text,inputReady:true}),authority);
  await until(()=>delivered.length===1,'selected Paseo Codex follow-up');
  expect(delivered).toEqual([draft.text]);
  expect(standalone).toBe(0);
  expect((await w.terminal.perform({operation:'list',requestId:crypto.randomUUID()})).sessions).toEqual([]);
});

test('a spoken choice for an external conversation never types into the previous project Workroom',async()=>{
  const w=await voiceWorld(cleanup,{agents:()=>({
    list:async(_owner,grant)=>({rows:grant.has(VIBE2)?[{
      ref:'ag_'+'c'.repeat(32),kind:'external',projectId:VIBE2,project:'vibe2',agent:'codex',surface:'desktop-app',
      state:'idle',title:'기존 Codex 대화',branch:null,ageSeconds:7,open:'window',
    }]:[]}),
    screen:async()=>({status:'unavailable',reason:'no-preview',capturedAt:new Date().toISOString()}),
    open:async()=>({status:'opened',brought:'window',screenFingerprint:null}),
  })});
  const voice=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),authority)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),authority);
  const initial=await call(w.provider,'connect_project_delegate',{targetId:VIBE,agent:'claude'});
  const room=initial.activeTarget.sessionId as string;
  await until(async()=>(await output(w.terminal,room)).includes('READY:claude'),'previous Workroom ready');
  const before=w.terminal.inspectSession(room,VIBE).inputRevision;
  expect(await call(w.provider,'connect_project_delegate',{targetId:VIBE2,agent:'codex'})).toMatchObject({state:'external-session-available'});
  expect((await w.host.perform(request('state',{sessionId:voice}),authority)).session?.activeTarget?.kind).toBe('ops');
  w.provider.event({type:'input_audio_buffer.committed',item_id:'external-choice'});
  w.provider.event({type:'conversation.item.input_audio_transcription.completed',item_id:'external-choice',transcript:'기존 Codex 대화로 해줘'});
  await Bun.sleep(150);
  expect(w.terminal.inspectSession(room,VIBE).inputRevision).toBe(before);
});

test('Live can choose the visible one-time Hermes Clear option by its bracketed number',async()=>{
  const w=await voiceWorld(cleanup,{hermesClearPrompt:true});
  const room=(await w.terminal.perform({operation:'start',requestId:crypto.randomUUID(),targetId:VIBE2,agent:'hermes',cols:100,rows:28})).session!;
  await until(async()=>(await output(w.terminal,room.id)).includes('[3] Cancel'),'native confirmation options');
  const phone={owner:'hermes-clear-phone',allowedTargets:new Set([VIBE2]),active:()=>true};
  const voice=(await w.host.perform(request('prepare',{target:{kind:'workroom',targetId:VIBE2,sessionId:room.id},mode:'conversation',consent:true}),phone)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),phone);
  const before=w.terminal.inspectSession(room.id,VIBE2).inputRevision;
  expect((await call(w.provider,'answer_workroom_prompt',{keys:['4']})).error).toContain('번호가 보이지 않습니다');
  expect(w.terminal.inspectSession(room.id,VIBE2).inputRevision).toBe(before);
  expect(await call(w.provider,'answer_workroom_prompt',{keys:['1','2']})).toMatchObject({state:'keys-sent',sessionId:room.id,keys:['1']});
  await until(async()=>(await output(w.terminal,room.id)).includes('SELECTED:1'),'Hermes accepted option one');
  expect(w.terminal.inspectSession(room.id,VIBE2).inputRevision).toBe(before+1);
  await w.host.perform(request('stop',{sessionId:voice}),phone);
},30_000);

test('Live sends an option only to the Workroom question read from the agent roster',async()=>{
  const externalRef='ag_'+'f'.repeat(32);
  let roster:MobileAgentRow[]=[];
  const w=await voiceWorld(cleanup,{trustPrompt:'claude',agents:()=>({
    list:async()=>({rows:roster.map(row=>({...row}))}),
    screen:async(_owner,target)=>({status:'text',capturedAt:new Date().toISOString(),truncated:false,
      lines:target.agentRef===externalRef?['Continue? Choose an option.']:['Stale Workroom preview']}),
    open:async()=>({status:'opened',brought:'window',screenFingerprint:null}),
  })});
  const voice=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),authority)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),authority);
  const previous=(await call(w.provider,'connect_project_delegate',{targetId:VIBE,agent:'claude'})).activeTarget.sessionId as string;
  const selected=(await w.terminal.perform({operation:'start',requestId:crypto.randomUUID(),targetId:VIBE2,agent:'claude',cols:100,rows:28})).session!.id;
  for(const room of [previous,selected])await until(async()=>(await output(w.terminal,room)).includes('Do you trust'),'Workroom question');
  const base={projectId:VIBE2,project:'vibe2',agent:'claude' as const,state:'idle' as const,branch:null,ageSeconds:0};
  roster=[{...base,ref:selected,kind:'workroom',surface:'workroom',title:'두 번째 워크룸',open:'workroom'},
    {...base,ref:externalRef,kind:'external',surface:'desktop-app',title:'외부 대화',open:'window'}];
  await call(w.provider,'list_project_agents',{});
  const before=w.terminal.inspectSession(previous,VIBE).inputRevision;
  expect(await call(w.provider,'read_project_agent_screen',{ref:externalRef})).toMatchObject({state:'observed-screen'});
  expect((await call(w.provider,'answer_workroom_prompt',{keys:['y','enter']})).error).toContain('원래 앱에서 선택');
  expect(w.terminal.inspectSession(previous,VIBE).inputRevision).toBe(before);

  const observed=await call(w.provider,'read_project_agent_screen',{ref:selected});
  expect(observed.question).toContain('Yes, I trust');
  expect(observed.output).toContain('Yes, I trust');
  expect(observed.output).not.toContain('Stale Workroom preview');
  const revision=w.terminal.inspectSession(selected,VIBE2).inputRevision;
  await call(w.provider,'list_project_agents',{});
  expect((await call(w.provider,'answer_workroom_prompt',{ref:selected,keys:['y','enter']})).error).toContain('현재 질문을 다시 읽으세요');
  expect(w.terminal.inspectSession(selected,VIBE2).inputRevision).toBe(revision);
  await call(w.provider,'read_project_agent_screen',{ref:selected});
  expect((await call(w.provider,'answer_workroom_prompt',{ref:externalRef,keys:['y','enter']})).error).toContain('원래 화면을 다시 읽으세요');
  const originalScreen=w.terminal.screenText.bind(w.terminal);
  w.terminal.screenText=async(sessionId,targetId)=>{
    const screen=await originalScreen(sessionId,targetId);
    return screen&&sessionId===selected?{...screen,rows:['Do you want to proceed?','❯ 1. Continue','  2. Cancel','Enter to confirm · Esc to cancel']}:screen;
  };
  expect((await call(w.provider,'answer_workroom_prompt',{ref:selected,keys:['1']})).error).toContain('질문 화면이 바뀌었습니다');
  expect(w.terminal.inspectSession(selected,VIBE2).inputRevision).toBe(revision);
  w.terminal.screenText=originalScreen;
  expect(await call(w.provider,'answer_workroom_prompt',{ref:selected,keys:['y','enter']})).toMatchObject({state:'keys-sent',sessionId:selected});
  await until(async()=>(await output(w.terminal,selected)).includes('TRUSTED:y'),'the selected Workroom accepts its answer');
  expect(w.terminal.inspectSession(previous,VIBE).inputRevision).toBe(before);
  await w.host.perform(request('stop',{sessionId:voice}),authority);
},30_000);

test('Live reads an already open Paseo question and answers only that agent ref',async()=>{
  const ref='ag_'+'a'.repeat(32),other='ag_'+'b'.repeat(32);
  const question={questionRef:'c'.repeat(64),questions:[{question:'Which layout?',options:['List','Table']}]};
  const base={projectId:VIBE2,project:'vibe2',agent:'claude',kind:'external',surface:'desktop-app',state:'needs-answer',
    branch:null,ageSeconds:0,title:'Paseo',open:'app'} as const;
  const answers:number[][]=[],failures:string[]=[];
  const w=await voiceWorld(cleanup,{reportFailure:area=>failures.push(area),agents:()=>({
    list:async()=>({rows:[{...base,ref},{...base,ref:other}]}),
    screen:async()=>({status:'unavailable',reason:'no-preview',capturedAt:new Date().toISOString()}),
    open:async()=>({status:'opened',brought:'app',screenFingerprint:null}),
    paseoReply:async(_owner,agentRef,_grant,active)=>agentRef===other&&active()?{state:'completed',output:'token: example'}:null,
    paseoQuestion:async(_owner,agentRef,_grant,active,input)=>{
      if(!active()||agentRef!==ref)return null;
      if('observe' in input)return question;
      answers.push(input.selections);
      return {state:'answered',completed:true} as const;
    },
  })});
  const voice=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),authority)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),authority);
  await call(w.provider,'list_project_agents',{});
  const pick={ref,questionRef:question.questionRef,selections:[2]};
  expect(await call(w.provider,'read_project_agent_screen',{ref:other})).toMatchObject({source:'paseo',
    state:'observed-external-reply',latestConversationReply:true,completed:true,output:'token: [redacted]'});
  expect(await call(w.provider,'read_project_agent_screen',{ref})).toMatchObject({paseoQuestion:question});
  expect(await call(w.provider,'answer_project_paseo_question',{...pick,ref:other})).toHaveProperty('error');
  expect(await call(w.provider,'answer_project_paseo_question',{...pick,selections:[3]})).toHaveProperty('error');
  await call(w.provider,'list_project_agents',{});
  expect(await call(w.provider,'answer_project_paseo_question',pick)).toHaveProperty('error');
  question.questions[0]!.options=['token: alpha','token: beta'];
  const ambiguous=await call(w.provider,'read_project_agent_screen',{ref});
  expect(ambiguous).toMatchObject({state:'needs-attention',completed:false});
  expect(ambiguous).not.toHaveProperty('paseoQuestion');
  expect(failures.at(-1)).toBe('voice-option');
  expect(await call(w.provider,'answer_project_paseo_question',pick)).toHaveProperty('error');
  expect(answers).toEqual([]);
  question.questions=Array.from({length:4},(_,index)=>({
    question:`질문 ${index+1} ${'가'.repeat(400)}`,
    options:Array.from({length:8},(_,choice)=>`옵션 ${choice+1} ${'나'.repeat(80)}`),
  }));
  const large=await call(w.provider,'read_project_agent_screen',{ref});
  expect(large).toMatchObject({state:'observed-screen',output:'',paseoQuestion:question});
  expect(Buffer.byteLength(JSON.stringify(large))).toBeLessThanOrEqual(16_000);
  question.questions=[{question:'Which layout?',options:['List','Table']}];
  await call(w.provider,'read_project_agent_screen',{ref});
  expect(await call(w.provider,'answer_project_paseo_question',pick)).toMatchObject({state:'answered',completed:true});
  expect(answers).toEqual([[2]]);
  await w.host.perform(request('stop',{sessionId:voice}),authority);
});

test('Live reads and answers the selected Orca Claude question without redirecting a stale choice',async()=>{
  const ref='ag_'+'a'.repeat(32),other='ag_'+'b'.repeat(32);
  const question={ref:'c'.repeat(64),screenProof:'proof-must-stay-local',question:'Which layout?',options:['List','Table']};
  const base={projectId:VIBE2,project:'vibe2',agent:'claude',kind:'external',surface:'orca',state:'idle',branch:null,ageSeconds:0,title:'Claude',open:'window'} as const;
  const answers:number[]=[];
  const w=await voiceWorld(cleanup,{agents:()=>({
    list:async()=>({rows:[{...base,ref},{...base,ref:other}]}),
    screen:async()=>({status:'unavailable',reason:'unreadable',capturedAt:new Date().toISOString()}),
    open:async()=>({status:'opened',brought:'window',screenFingerprint:null}),
    orcaQuestion:async(_owner,agentRef,_grant,active,input)=>{
      if(!active()||agentRef!==ref)return null;
      if('observe' in input)return question;
      expect(input.question).toBe(question);
      answers.push(input.option);
      return {state:'written'} as const;
    },
  })});
  const voice=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),authority)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),authority);
  await call(w.provider,'list_project_agents',{});
  const pick={ref,questionRef:question.ref,option:2};
  expect(await call(w.provider,'answer_orca_question',pick)).toHaveProperty('error');
  const observed=await call(w.provider,'read_project_agent_screen',{ref});
  expect(observed.orcaQuestion).toEqual({questionRef:question.ref,question:question.question,options:question.options});
  expect(observed.output).toBe('Which layout?\n1. List\n2. Table');
  expect(JSON.stringify(observed)).not.toContain(question.screenProof);
  expect(await call(w.provider,'answer_orca_question',{...pick,ref:other})).toHaveProperty('error');
  await call(w.provider,'list_project_agents',{});
  expect(await call(w.provider,'answer_orca_question',pick)).toHaveProperty('error');
  question.options=['List',' LIST '];
  const ambiguous=await call(w.provider,'read_project_agent_screen',{ref});
  expect(ambiguous).toMatchObject({state:'needs-attention',completed:false});
  expect(ambiguous).not.toHaveProperty('orcaQuestion');
  expect(await call(w.provider,'answer_orca_question',pick)).toHaveProperty('error');
  expect(answers).toEqual([]);
  question.options=['List','Table'];
  await call(w.provider,'read_project_agent_screen',{ref});
  expect(await call(w.provider,'answer_orca_question',pick)).toMatchObject({state:'answered',completed:true});
  expect(answers).toEqual([2]);
  await w.host.perform(request('stop',{sessionId:voice}),authority);
});

test.each([
  ['claude','원래 Claude Code 대화','claude-sonnet-5-5','high'],
  ['hermes','원래 Hermes 대화','fixture-hermes-model','ultra'],
] as const)('Live reads the exact %s Desktop settings as stored values',async(agent,title,model,effort)=>{
  const ref='ag_'+'e'.repeat(32);
  const w=await voiceWorld(cleanup,{agents:()=>({
    list:async()=>({rows:[{ref,kind:'external',projectId:VIBE2,project:'vibe2',agent,surface:'desktop-app',
      state:'idle',title,branch:null,ageSeconds:7,open:'window'}]}),
    screen:async()=>({status:'unavailable',reason:'no-preview',capturedAt:new Date().toISOString()}),
    open:async()=>({status:'opened',brought:'window',screenFingerprint:null}),
    desktopSessionConfiguration:async(_owner,value,grant,active)=>{
      expect(value).toBe(ref);expect(grant.has(VIBE2)).toBe(true);expect(active()).toBe(true);
      return {model,current:effort,title};
    },
  })});
  const voice=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),authority)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),authority);
  const list=await call(w.provider,'list_project_agents',{kind:'external'});
  expect(list.agents).toEqual([expect.objectContaining({ref,configuration:'read-only'})]);
  expect(await call(w.provider,'read_agent_effort',{ref})).toMatchObject({
    currentFrom:'app-session-settings',model,current:effort,choices:[],
  });
  expect(await call(w.provider,'prepare_agent_effort',{ref,level:'low'})).toHaveProperty('error');
});

test('a protected Control observation keeps the reviewed Live draft and reports a held submission',async()=>{
  const ref='ag_'+'c'.repeat(32),text='작업 결과를 알려줘';
  let attempts=0;
  const w=await voiceWorld(cleanup,{agents:()=>({
    list:async()=>({rows:[{ref,kind:'external',projectId:VIBE2,project:'vibe2',agent:'codex',surface:'desktop-app',
      state:'idle',title:'원래 대화',branch:null,ageSeconds:1,open:'window'}]}),
    screen:async()=>({status:'unavailable',reason:'no-preview',capturedAt:new Date().toISOString()}),
    open:async()=>({status:'opened',brought:'window',screenFingerprint:null}),
    supportsFollowup:()=>true,
    followup:async()=>{attempts++;throw new LiveExternalInputBlocked('화면 관찰을 확인하지 못했습니다: protected-foreground');},
  })});
  const voice=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),authority)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),authority);
  await call(w.provider,'list_project_agents',{});
  expect(await call(w.provider,'prepare_external_agent_instruction',{ref,text})).toMatchObject({state:'awaiting-user'});
  const draft=(await w.host.perform(request('state',{sessionId:voice}),authority)).session!.draft!;
  const submit=request('submit',{sessionId:voice,draftId:draft.id,text:draft.text,inputReady:true});
  const held=await w.host.perform(submit,authority);
  expect(held.session?.notice).toBe('전송 보류 · 화면 관찰을 확인하지 못했습니다: protected-foreground');
  expect(held.session?.draft).toEqual(draft);
  expect(await w.host.perform(submit,authority)).toEqual(held);
  expect(attempts).toBe(1);
});

test.each(['immediate','timer','file','file-after-acceptance','immediate-file','file-wal'] as const)('a fresh roster keeps the original external receipt (%s)',async source=>{
  const delayed=!source.startsWith('immediate'),watchFile=source.includes('file');
  const wal=source==='file-wal';
  const folder=mkdtempSync(join(tmpdir(),'live-receipt-watch-'));
  cleanup.push(()=>rmSync(folder,{recursive:true,force:true}));
  const transcript=join(folder,'original.jsonl');
  writeFileSync(transcript,'');
  let closed=0,fallbackReleased=false;
  const original='ag_'+'c'.repeat(32),replacement='ag_'+'d'.repeat(32);
  let listCount=0,reads=0,sends=0,accepted=!delayed,complete=false;
  let continueReading!:()=>void;
  const nextPoll=new Promise<void>(resolve=>{continueReading=()=>{fallbackReleased=true;resolve();};});
  const w=await voiceWorld(cleanup,{
    wait:(ms,signal)=>ms<=75?Bun.sleep(ms):new Promise<void>((resolve,reject)=>{
      const stop=()=>reject(signal.reason);
      if(signal.aborted)stop();
      else{
        signal.addEventListener('abort',stop,{once:true});
        void nextPoll.then(()=>{signal.removeEventListener('abort',stop);resolve();});
      }
    }),
    agents:()=>({
      list:async()=>({rows:[{ref:++listCount===1?original:replacement,kind:'external',projectId:VIBE2,project:'vibe2',
        agent:'claude',surface:'orca',state:'working',title:'원래 보고',branch:null,ageSeconds:1,open:'window'}]}),
      screen:async()=>({status:'unavailable',reason:'no-preview',capturedAt:new Date().toISOString()}),
      open:async()=>({status:'opened',brought:'window',screenFingerprint:null}),
      supportsFollowup:()=>true,
      followup:async(_owner,ref)=>{
        expect(ref).toBe(original);sends++;
        return {read:()=>{reads++;return {accepted:accepted||complete,completed:complete,output:complete?'목록 갱신 뒤에도 원래 대화의 보고를 받았어요.':''};},
          ...(delayed?{abandonConfirmation:()=>{}}:{}),
          ...(watchFile?{watchReceipt:(changed:()=>void)=>{
            const stop=watchLiveReceiptFile(transcript,changed,wal);
            return stop?()=>{closed++;stop();}:undefined;
          }}:{})};
      },
    }),
  });
  const voice=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),authority)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),authority);
  try{
    await call(w.provider,'list_project_agents',{});
    expect(await call(w.provider,'prepare_external_agent_instruction',{ref:original,text:'작업 결과를 알려줘'})).toMatchObject({state:'awaiting-user'});
    const draft=(await w.host.perform(request('state',{sessionId:voice}),authority)).session!.draft!;
    const send=request('submit',{sessionId:voice,draftId:draft.id,text:draft.text,inputReady:true});
    const receipt=await w.host.perform(send,authority);
    expect(receipt.session?.notice).toContain(delayed?'입력 접수를 확인 중':'입력 접수이며');
    expect(await w.host.perform(send,authority)).toEqual(receipt);
    expect(sends).toBe(1);
    await until(()=>reads===1,'original external report observer');
    await call(w.provider,'list_project_agents',{});
    expect(await call(w.provider,'prepare_external_agent_instruction',{ref:original,text:'이전 선택에 다시 보내'})).toHaveProperty('error');
    if(source==='file-after-acceptance'){
      accepted=true;
      appendFileSync(transcript,'input receipt\n');
      await until(async()=>(await w.host.perform(request('state',{sessionId:voice}),authority)).session?.notice.includes('입력 접수이며')===true,'accepted before the external result');
    }
    complete=true;
    if(watchFile)appendFileSync(wal?`${transcript}-wal`:transcript,'new turn\n');
    else continueReading();
    await until(()=>JSON.stringify(w.provider.outputs).includes('목록 갱신 뒤에도 원래 대화의 보고를 받았어요.'),'external report after roster refresh');
    if(watchFile){
      expect(fallbackReleased).toBe(false);
      expect(closed).toBe(1);
    }
    expect((await w.host.perform(request('state',{sessionId:voice}),authority)).session?.notice).toContain('입력 접수이며');
    expect(sends).toBe(1);
  }finally{continueReading();}
});

test('OPS on Antigravity delegates 「바이브2 담당자」 to a Claude workroom by voice, and each voice keeps its own record',async()=>{
  const w=await world();
  // The OPS workroom was opened with Antigravity.
  const opsRoom=(await w.terminal.perform({operation:'start',requestId:crypto.randomUUID(),targetId:OPS,agent:'agy',cols:100,rows:28})).session!;
  await until(async()=>(await output(w.terminal,opsRoom.id)).includes('READY:agy'),'the OPS agy workroom');

  const opsVoice=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true,recordConsent:true}),authority)).session!.id;
  await w.host.perform(request('connect',{sessionId:opsVoice,sdp:'v=0'}),authority);

  // 1. The transcribed 「바이브2」 misses, and the answer hands back the exact names.
  const miss=await call(w.provider,'resolve_target_alias',{alias:'바이브2 담당자'});
  expect(miss).toMatchObject({resolved:false,code:'TARGET_ALIAS_NOT_FOUND'});
  expect(miss.candidates).toContainEqual({id:VIBE2,name:'vibe2',aliases:['Vibe Coding Guide v2']});
  // 2. The model maps the pronunciation to the exact name.
  expect(await call(w.provider,'resolve_target_alias',{alias:'vibe2'})).toEqual({resolved:true,kind:'project',projectId:VIBE2,projectName:'vibe2',role:'managed'});
  // 3. 「클로드로」: a Claude workroom is opened even though codex/agy exist elsewhere.
  const connected=await call(w.provider,'connect_project_delegate',{targetId:VIBE2,agent:'claude'});
  expect(connected).toMatchObject({state:'delegate-connected',agent:'claude',reused:false,activeTarget:{kind:'workroom',label:'vibe2',targetId:VIBE2,agent:'claude'}});
  const claudeRoom=connected.activeTarget.sessionId as string;
  expect((await w.host.perform(request('state',{sessionId:opsVoice}),authority)).session!.activeTarget).toMatchObject({kind:'workroom',targetId:VIBE2,sessionId:claudeRoom,agent:'claude'});
  await until(async()=>(await output(w.terminal,claudeRoom)).includes('READY:claude'),'the Claude workroom');

  // 4. Talking to the project AI relays (VOC 2026-09-30): what the person says is typed into its workroom; no draft.
  expect((await call(w.provider,'prepare_delegate_instruction',{text:'README 첫 줄을 알려줘'})).error).toMatch(/그대로 입력/);
  w.provider.event({type:'input_audio_buffer.committed',item_id:'relay_user_1'});
  w.provider.event({type:'conversation.item.input_audio_transcription.completed',item_id:'relay_user_1',transcript:'README 첫 줄을 알려줘'});
  await until(async()=>(await output(w.terminal,claudeRoom)).includes('GOT:claude:README 첫 줄을 알려줘'),'Claude to receive the instruction');
  expect(await output(w.terminal,opsRoom.id)).not.toContain('GOT:');

  // 5. Calling the project again without naming an AI reuses the running Claude workroom.
  expect(await call(w.provider,'connect_project_delegate',{targetId:VIBE2})).toMatchObject({agent:'claude',reused:true,activeTarget:{sessionId:claudeRoom}});
  // 6. App/folder requests go to the running OPS workroom — on Antigravity, as it was opened.
  expect(await call(w.provider,'prepare_ops_instruction',{text:'vibe2 폴더를 Finder로 열어 줘'})).toMatchObject({state:'awaiting-user',agent:'agy',reused:true,target:'AgentsToZ-Control · agy'});
  const opsDraft=(await w.host.perform(request('state',{sessionId:opsVoice}),authority)).session!.draft!;
  await w.host.perform(request('discard',{sessionId:opsVoice,draftId:opsDraft.id}),authority);
  expect((await w.terminal.perform({operation:'list',requestId:crypto.randomUUID()})).sessions!.filter(session=>session.state==='running').map(session=>`${session.targetId}:${session.agent}`).sort()).toEqual([`${OPS}:agy`,`${VIBE2}:claude`].sort());

  // What was said after switching to vibe2's delegate is vibe2's record (VOC 2026-09-29: talking
  // straight to a staff member is not the department head's conversation); OPS keeps one line about it.
  w.provider.event({type:'conversation.item.input_audio_transcription.completed',item_id:'delegate_user_1',transcript:'테스트 상태 알려줘'});
  w.provider.event({type:'response.output_audio_transcript.done',item_id:'delegate_ai_1',transcript:'vibe2 Claude 워크룸은 대기 중입니다.'});
  expect((await w.host.perform(request('stop',{sessionId:opsVoice}),authority)).session!.state).toBe('ended');

  // A voice conversation started inside the vibe2 workroom stays with vibe2.
  const projectVoice=(await w.host.perform(request('prepare',{target:{kind:'workroom',targetId:VIBE2,sessionId:claudeRoom},mode:'conversation',consent:true,recordConsent:true}),authority)).session!;
  expect(projectVoice.label).toBe('vibe2 · claude');
  await w.host.perform(request('connect',{sessionId:projectVoice.id,sdp:'v=0'}),authority);
  w.provider.event({type:'conversation.item.input_audio_transcription.completed',item_id:'project_user_1',transcript:'테스트를 다시 돌려 줘'});
  await w.host.perform(request('stop',{sessionId:projectVoice.id}),authority);

  const opsHistory=(await w.store.list(undefined,'ops')).sessions,projectHistory=(await w.store.list(undefined,VIBE2)).sessions;
  expect(opsHistory.map(session=>session.id)).toEqual([opsVoice]);
  expect(opsHistory[0]).toMatchObject({kind:'ops',targetId:null,label:'AgentsToZ OPS',turnCount:1,complete:true});
  expect(projectHistory.map(session=>session.id)[0]).toBe(projectVoice.id);
  expect(projectHistory[0]).toMatchObject({kind:'workroom',targetId:VIBE2,label:'vibe2 · claude',turnCount:1,complete:true});
  // The relayed line plus the two spoken after the switch.
  expect(projectHistory[1]).toMatchObject({kind:'workroom',targetId:VIBE2,label:'vibe2 · claude',turnCount:3,complete:true});
  expect((await w.store.list()).scopes).toEqual([{key:VIBE2,kind:'workroom',label:'vibe2'},{key:'ops',kind:'ops',label:'AgentsToZ OPS'}]);
  await w.store.assertRememberable(projectHistory[1]!.id);
  await w.store.assertRememberable(opsVoice);await w.store.assertRememberable(projectVoice.id);
},30_000);

test('by voice, 「헤르메스 담당자」 and 「아젠투지개발」 resolve exactly as they do in chat',async()=>{
  const w=await world();
  const voice=(await w.host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),authority)).session!.id;
  await w.host.perform(request('connect',{sessionId:voice,sdp:'v=0'}),authority);
  expect(await call(w.provider,'resolve_target_alias',{alias:'헤르메스 담당자'})).toMatchObject({resolved:true,projectId:HERMES,projectName:'헤르메스'});
  expect(await call(w.provider,'resolve_target_alias',{alias:'Claude Agent Config'})).toMatchObject({resolved:true,projectId:HERMES});
  // No DEV folder is registered here: the DEV alias says so instead of guessing.
  expect(await call(w.provider,'resolve_target_alias',{alias:'아젠투지개발'})).toMatchObject({resolved:false,candidates:[]});
  const listed=await call(w.provider,'list_projects',{query:'vibe'});
  expect(listed).toMatchObject({total:2,nextOffset:null});
  expect(listed.projects.map((project:{name:string})=>project.name).sort()).toEqual(['vibe','vibe2']);
  await w.host.perform(request('stop',{sessionId:voice}),authority);
},20_000);

test('Workroom activity requires final reply evidence for the submitted revision',async()=>{
  const stages:string[]=[];
  const w=await voiceWorld(cleanup,{reportActivity:stage=>stages.push(stage)});
  const room=(await w.terminal.perform({operation:'start',requestId:crypto.randomUUID(),targetId:VIBE,agent:'claude',cols:100,rows:28})).session!.id;
  await until(async()=>(await output(w.terminal,room)).includes('READY:claude'),'the Workroom is ready');
  const sessionId=(await w.host.perform(request('prepare',{target:{kind:'workroom',targetId:VIBE,sessionId:room},mode:'conversation',consent:true}),authority)).session!.id;
  await w.host.perform(request('connect',{sessionId,sdp:'v=0'}),authority);

  const inspect=w.terminal.inspectSession.bind(w.terminal);
  let replyRevision:number|null=null;
  w.terminal.inspectSession=(id,target)=>{
    const actual=inspect(id,target);
    return id===room&&actual.inputRevision===1
      ?{...actual,completedInputRevision:1,replyInputRevision:replyRevision}:actual;
  };
  w.provider.event({type:'input_audio_buffer.committed',item_id:'activity_workroom'});
  w.provider.event({type:'conversation.item.input_audio_transcription.completed',item_id:'activity_workroom',transcript:'private fixture request'});
  await until(()=>stages.includes('instruction-accepted'),'the exact Workroom input was accepted');
  await until(async()=>(await output(w.terminal,room)).includes('GOT:claude:private fixture request'),'the Workroom printed its output');
  expect(stages).toEqual(['call-opened','instruction-accepted']);
  replyRevision=0;
  await Bun.sleep(100);
  expect(stages).not.toContain('result-completed');
  replyRevision=1;
  await until(()=>stages.includes('result-completed'),'the matching turn has final reply evidence');
  expect(stages).toEqual(['call-opened','instruction-accepted','result-completed']);
});
