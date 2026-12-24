import {afterEach,expect,test} from 'bun:test';
import {VoiceSessionHost,type VoiceAuthority,type VoiceResolvedTarget} from '../src/voiceSessionHost';
import {normalizeVoiceRequest,normalizeVoiceResponse,type VoiceRequest,type VoiceResponse,type VoiceSnapshot} from '../src/voiceSessionProtocol';
import {normalizeMobileWorkspaceRequest,normalizeMobileWorkspaceResult,workspaceScope} from '../src/mobileWorkspaceProtocol';
import type {VoiceProviderInput} from '../src/voiceRealtimeProvider';
import {createVoiceOpsReceiptRefStore,remoteVoiceTransport} from '../src/voiceSessionClient';
import {AI_TERMINAL_REQUEST_INVALID_CODE} from '../src/aiTerminalProtocol';
import {normalizeRemoteTerminalRequest,normalizeRemoteTerminalResult} from '../src/remoteControlTerminalProtocol';
import {VOICE_AGENT_NAME_GUIDANCE,VOICE_TARGET_CALL_GUIDANCE} from '../src/voiceOrchestrationGuidance';
const hosts:VoiceSessionHost[]=[];afterEach(async()=>{await Promise.all(hosts.splice(0).map(h=>h.shutdown()));});
const request=(action:VoiceRequest['action'],other:Partial<VoiceRequest>={})=>({action,requestId:crypto.randomUUID(),...other});
const authority:VoiceAuthority={owner:'local',active:()=>true};
function fixture(options:{opsReceiptsV1?:true;delay?:Promise<void>;send?:()=>Promise<void>;observe?:()=>Promise<unknown>;close?:()=>Promise<void|{confirmed:boolean}>}={}){
 let event:VoiceProviderInput['onEvent']=()=>{},closed=0,connected=0,keyReads=0,sends=0,valid=true,now=1000;
 const outputs:Record<string,unknown>[]=[],inputs:VoiceProviderInput[]=[];
 const binding:VoiceResolvedTarget={label:'fixture · codex',key:'fixed-fixture',validate:async()=>{if(!valid)throw Error('changed');},tools:[],run:async()=>({}),review:async()=>({label:'fixture · codex',send:async()=>{sends++;await options.send?.();},observe:options.observe})};
 const host=new VoiceSessionHost({opsReceiptsV1:options.opsReceiptsV1,now:()=>now,wait:async()=>{},credentials:{status:()=>({configured:true,model:'gpt-realtime-2.1',voice:'marin'}),key:async()=>{keyReads++;return 'test-only-secret';},configure:async()=>({configured:true})},bind:async()=>binding,provider:async i=>{inputs.push(i);event=i.onEvent;connected++;await options.delay;return {sdp:'v=0\r\n'+'x'.repeat(9000),send:e=>outputs.push(e),close:async()=>{closed++;return options.close?.();}};}});hosts.push(host);
 const perform=(r:VoiceRequest,a=authority)=>host.perform(r,a);
 const prepare=async(mode:'dictation'|'conversation'='dictation',a=authority)=>(await perform(request('prepare',{target:{kind:'workroom',targetId:'project_fixture',sessionId:'terminal_fixture'},mode,consent:true}),a)).session!.id;
 return {host,perform,prepare,binding,event:(e:Record<string,unknown>)=>event(e),stats:()=>({closed,connected,keyReads,sends}),outputs,inputs,invalidate:()=>{valid=false;},advance:(ms:number)=>{now+=ms;}};
}
const settle=()=>new Promise(r=>setTimeout(r,5));

test('a superseded voice transport cannot replace the current receipt of the same pairing',async()=>{
 const refs=createVoiceOpsReceiptRefStore(),controller={};
 const firstId=crypto.randomUUID(),latestId=crypto.randomUUID();
 const session:VoiceSnapshot={id:'voice_fixture',state:'active',mode:'conversation',provider:'openai',label:'fixture',draft:null,notice:'',expiresAt:1000};
 let releaseOld!:()=>void;
 const delayed=new Promise<void>(resolve=>{releaseOld=resolve;});
 const make=(reference:string,wait?:Promise<void>)=>remoteVoiceTransport(async message=>{
  const voice=message.workspace.voice!;
  if(voice.action==='state')await wait;
  return {kind:'workspace',action:'voice',voice:voice.action==='state'?{session,opsReceiptRef:reference}:{configured:true,opsReceiptsV1:true}};
 },'registered_ops',undefined,undefined,undefined,true,refs(controller,'registered_ops'));
 const previous=make(firstId);
 await previous(request('capabilities'));
 const held=previous(request('state',{sessionId:session.id}));
 const current=make(latestId);
 await current(request('capabilities'));
 await current(request('state',{sessionId:session.id}));
 releaseOld();
 await held;
 expect(current.ownedOpsReceipt?.snapshot()).toBe(latestId);
 expect(refs({},'registered_ops').current).toBeNull();
 expect(refs(controller,'updated_ops').current).toBeNull();
});

test('remote OPS voice draft waits for confirmation and reads the receiving result without opening a caller-side Workroom',async()=>{
 const f=fixture(),endpointId=crypto.randomUUID(),requestId=crypto.randomUUID();let sent=0;
 f.binding.reviewRemoteOps=async id=>{expect(id).toBe(endpointId);return {label:'2호 · OPS',remoteRequest:{endpointId,requestId},send:async()=>{sent++;},observe:async()=>({state:'completed',completed:true,observationFinished:true,output:'상대 단말 처리 결과',evidence:'상대 단말 확인'})};};
 const sessionId=await f.prepare('conversation');await f.perform(request('connect',{sessionId,sdp:'v=0'}));
 f.event({type:'response.function_call_arguments.done',call_id:'remote_ops_review',name:'prepare_remote_ops_instruction',arguments:JSON.stringify({endpointId,text:'2호에서 상태 확인해줘'})});await settle();
 const snapshot=(await f.perform(request('state',{sessionId}))).session!;
 expect(snapshot.draft?.label).toBe('2호 · OPS');expect(snapshot.openedWorkroom).toBeUndefined();expect(sent).toBe(0);
 await f.perform(request('submit',{sessionId,draftId:snapshot.draft!.id,text:snapshot.draft!.text,inputReady:true}));await settle();
 expect((await f.perform(request('state',{sessionId}))).session?.notice).toContain(requestId);
 expect(sent).toBe(1);expect(JSON.stringify(f.outputs)).toContain('상대 단말 처리 결과');
});

test('voice OPS receipt reference requires a recorded original and both client and peer OPS opt-in',async()=>{
 const f=fixture({opsReceiptsV1:true}),endpointId=crypto.randomUUID(),originalRequestId=crypto.randomUUID();
 const peer={owner:'paired-phone',active:()=>true,remoteOpsAllowed:true};
 let recorded=false,probes=0;
 f.binding.reviewRemoteOps=async()=>({label:'2호 · OPS',remoteRequest:{endpointId,requestId:originalRequestId},send:async()=>{throw Error('ack lost');}});
 f.binding.hasOwnedOpsReceipt=async id=>{expect(id).toBe(originalRequestId);probes++;return recorded;};
 const sessionId=(await f.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),peer)).session!.id;
 await f.perform(request('connect',{sessionId,sdp:'v=0'}),peer);
 const capabilities=(opsReceiptsV1?:true)=>f.perform(request('capabilities',{opsReceiptsV1}),peer);
 expect((await capabilities()).opsReceiptsV1).toBeUndefined();
 expect((await capabilities(true)).opsReceiptsV1).toBe(true);
 const state=(opsReceiptsV1?:true)=>f.perform(request('state',{sessionId,opsReceiptsV1}),peer);
 f.event({type:'response.function_call_arguments.done',call_id:'owned_draft',name:'prepare_remote_ops_instruction',arguments:JSON.stringify({endpointId,text:'상태 확인'})});
 await settle();
 const draft=(await state(true)).session!.draft!;
 expect(probes).toBe(0);
 await expect(f.perform(request('submit',{sessionId,draftId:draft.id,text:draft.text,inputReady:true}),peer)).rejects.toThrow('ack lost');
 expect((await state(true)).opsReceiptRef).toBeUndefined();
 recorded=true;
 expect((await state()).opsReceiptRef).toBeUndefined();
 expect(normalizeVoiceResponse(await state(true)).opsReceiptRef).toBe(originalRequestId);
 expect((await state(true)).opsReceiptRef).toBe(originalRequestId);
 expect(probes).toBe(2);
 await expect(f.perform(request('state',{sessionId,opsReceiptsV1:true}),{...peer,remoteOpsAllowed:false})).rejects.toThrow('권한이 변경');
 await f.perform(request('stop',{sessionId}),peer);
 expect((await state(true)).opsReceiptRef).toBeUndefined();
});

test('voice OPS receipt transport negotiates only a read and rejects mismatched original IDs',async()=>{
 const seen:VoiceRequest[]=[],originalOpsRequestId=crypto.randomUUID();
 let returnedId=originalOpsRequestId;
 const transport=remoteVoiceTransport(async incoming=>{
   const voice=incoming.workspace.voice!;seen.push(voice);
   return {kind:'workspace',action:'voice',voice:voice.action==='capabilities'
     ? {configured:true,...(voice.opsReceiptsV1?{opsReceiptsV1:true as const}:{})}
     : {opsReceipt:{requestId:returnedId,state:'completed',result:'완료',evidence:'fixture'}}};
 },'registered_ops',undefined,undefined,undefined,true);
 const read=request('ops.receipt',{originalOpsRequestId});
 await expect(transport(read)).rejects.toThrow('지원하지 않습니다');
 expect(seen).toEqual([]);
 await transport(request('capabilities'));
 expect((await transport(read)).opsReceipt?.requestId).toBe(originalOpsRequestId);
 expect(seen.map(({action})=>action)).toEqual(['capabilities','ops.receipt']);
 returnedId=crypto.randomUUID();
 await expect(transport(read)).rejects.toThrow('원래 요청과 다릅니다');
 expect(()=>normalizeVoiceRequest({...read,endpointId:crypto.randomUUID()})).toThrow();
 expect(()=>normalizeVoiceRequest({...read,sessionId:'voice_fixture'})).toThrow();
 expect(()=>normalizeVoiceResponse({opsReceipt:{requestId:originalOpsRequestId,state:'completed',result:'한'.repeat(501)}})).toThrow();
 expect(()=>normalizeVoiceResponse({opsReceipt:{requestId:originalOpsRequestId,state:'completed',endpointId:returnedId}})).toThrow();
});

test('cold voice recovery is opt-in, strict, read-only, and ignores a superseded pairing transport',async()=>{
 const refs=createVoiceOpsReceiptRefStore(),controller={},targetId='registered_ops';
 const ref=refs(controller,targetId),original=crypto.randomUUID(),seen:VoiceRequest[]=[];
 let release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 const make=(wait?:Promise<void>)=>remoteVoiceTransport(async incoming=>{
  const voice=incoming.workspace.voice!;seen.push(voice);
  if(voice.action==='capabilities'){
   await wait;
   return {kind:'workspace',action:'voice',voice:{opsRecoveryV1:true,opsReceiptsV1:true}};
  }
  if(voice.action==='ops.recover')return {kind:'workspace',action:'voice',voice:{recoveredOpsRequest:{state:'found',requestId:original}}};
  return {kind:'workspace',action:'voice',voice:{opsReceipt:{requestId:original,state:'completed'}}};
 },targetId,undefined,undefined,undefined,'after-ready',ref);
 const previous=make(held);
 expect(seen).toHaveLength(0);
 const first=previous.ownedOpsReceipt!.recover();
 const current=make();
 release();
 await expect(first).rejects.toThrow('기기가 변경');
 expect(seen.map(r=>r.action)).toEqual(['capabilities']);
 const id=await current.ownedOpsReceipt!.recover();
 expect(id).toBe(original);
 expect(current.ownedOpsReceipt!.snapshot()).toBeNull();
 expect((await current(request('ops.receipt',{originalOpsRequestId:id!}))).opsReceipt?.requestId).toBe(original);
 expect(seen.map(r=>r.action)).toEqual(['capabilities','capabilities','ops.recover','ops.receipt']);
 expect(seen[1]).toMatchObject({opsReceiptsV1:true,opsRecoveryV1:true});
 expect(seen[3]?.originalOpsRequestId).toBe(original);
 expect(()=>normalizeVoiceRequest(request('ops.recover',{originalOpsRequestId:original}))).toThrow();
 expect(()=>normalizeVoiceRequest(request('state',{sessionId:'voice_fixture',opsRecoveryV1:true}))).toThrow();
 expect(()=>normalizeVoiceResponse({recoveredOpsRequest:{state:'empty',requestId:original}})).toThrow();
 expect(()=>normalizeVoiceResponse({recoveredOpsRequest:{state:'found',requestId:'not-an-original-id'}})).toThrow();
});

test('older voice hosts receive one recovery capability request and no lookup',async()=>{
 const seen:VoiceRequest[]=[];
 const transport=remoteVoiceTransport(async incoming=>{
  seen.push(incoming.workspace.voice!);
  throw Object.assign(Error('legacy decoder'),{code:AI_TERMINAL_REQUEST_INVALID_CODE});
 },'registered_ops',undefined,undefined,undefined,'after-ready');
 await expect(transport.ownedOpsReceipt!.recover()).rejects.toThrow('지원하지 않습니다');
 expect(seen.map(r=>r.action)).toEqual(['capabilities']);
 expect(seen[0]?.opsRecoveryV1).toBe(true);
});

test.each([false,true])('voice OPS receipt negotiation leaves a legacy host on its normal state protocol (diagnostics %s)',async(diagnostics)=>{
 const seen:VoiceRequest[]=[];
 const transport=remoteVoiceTransport(async incoming=>{
   const voice=incoming.workspace.voice!;seen.push(voice);
   if(voice.opsReceiptsV1)throw Object.assign(Error('legacy decoder'),{code:AI_TERMINAL_REQUEST_INVALID_CODE});
   return {kind:'workspace',action:'voice',voice:{configured:true,...(voice.prepareDiagnostics?{prepareDiagnostics:true as const}:{})}};
 },'registered_ops',()=>{},()=>diagnostics,undefined,true);
 const caps=await transport(request('capabilities'));
 expect(caps.opsReceiptsV1).toBeUndefined();
 expect(caps.prepareDiagnostics).toBe(diagnostics?true:undefined);
 await transport(request('state',{sessionId:'voice_fixture'}));
 await expect(transport(request('ops.receipt',{originalOpsRequestId:crypto.randomUUID()}))).rejects.toThrow('지원하지 않습니다');
 expect(seen.map(({action,opsReceiptsV1,prepareDiagnostics,includeFailureAreas})=>[action,opsReceiptsV1,prepareDiagnostics,includeFailureAreas])).toEqual([
   ['capabilities',true,diagnostics?true:undefined,undefined],
   ['capabilities',undefined,diagnostics?true:undefined,undefined],
   ['state',undefined,undefined,diagnostics?true:undefined],
 ]);
});

test('a 전체방 voice question is a draft first and reports each device apart after confirmation',async()=>{
 const f=fixture();let sent=0,to:readonly string[]=[];
 f.binding.reviewRoomQuestion=async names=>{to=names;return {label:'전체방 질문 · 3호-회사',send:async()=>{sent++;},observe:async()=>({state:'completed',completed:true,observationFinished:true,output:'3호-회사: v3170 통과'})};};
 const sessionId=await f.prepare('conversation');await f.perform(request('connect',{sessionId,sdp:'v=0'}));
 f.event({type:'response.function_call_arguments.done',call_id:'room_question',name:'prepare_room_question',arguments:JSON.stringify({to:['3호'],text:'빌드 상태 알려줘'})});await settle();
 const snapshot=(await f.perform(request('state',{sessionId}))).session!;
 expect(to).toEqual(['3호']);expect(snapshot.draft?.label).toBe('전체방 질문 · 3호-회사');expect(sent).toBe(0);
 await f.perform(request('submit',{sessionId,draftId:snapshot.draft!.id,text:snapshot.draft!.text,inputReady:true}));await settle();
 expect(sent).toBe(1);expect(JSON.stringify(f.outputs)).toContain('3호-회사: v3170 통과');
 f.event({type:'response.function_call_arguments.done',call_id:'room_question_bad',name:'prepare_room_question',arguments:JSON.stringify({to:'3호',text:'x'})});await settle();
 expect(JSON.stringify(f.outputs)).toContain('to에는 기기 이름을 1-8개 넣거나 생략하세요.');
});

test('a failed remote OPS observation ends once and tells voice to distinguish failure from progress',async()=>{
 let observations=0;const f=fixture({observe:async()=>{observations++;return {state:'failed',completed:false,observationFinished:true,output:'상대 OPS의 실행 실패'};}});
 const sessionId=await f.prepare('conversation');await f.perform(request('connect',{sessionId,sdp:'v=0'}));
 f.event({type:'response.function_call_arguments.done',call_id:'failed_ops_observe',name:'prepare_instruction',arguments:JSON.stringify({text:'상태 확인'})});await settle();
 const draft=(await f.perform(request('state',{sessionId}))).session!.draft!;
 await f.perform(request('submit',{sessionId,draftId:draft.id,text:draft.text,inputReady:true}));await settle();
 expect(observations).toBe(1);const messages=JSON.stringify(f.outputs);expect(messages).toContain('상대 OPS의 실행 실패');expect(messages).toContain('unknown이면 결과 미확정');expect(messages).not.toContain('자동 관찰 시간이 끝났습니다');
});
test('host stop awaits provider termination and reports an unconfirmed cleanup without leaking its error',async()=>{
 let release!:(value:{confirmed:boolean})=>void,finished=false;const f=fixture({close:()=>new Promise(resolve=>{release=resolve;})}),id=await f.prepare();await f.perform(request('connect',{sessionId:id,sdp:'v=0'}));
 const stopping=f.perform(request('stop',{sessionId:id})).then(value=>{finished=true;return value;});await settle();expect(finished).toBe(false);release({confirmed:false});const result=await stopping;expect(result.session?.state).toBe('ended');expect(result.session?.notice).toContain('확인하지 못했습니다');expect(f.stats().closed).toBe(1);
 const g=fixture({close:async()=>{throw Error('credential-private-detail');}}),second=await g.prepare();await g.perform(request('connect',{sessionId:second,sdp:'v=0'}));const stopped=await g.perform(request('stop',{sessionId:second}));expect(stopped.session?.state).toBe('ended');expect(stopped.session?.notice).not.toContain('credential-private-detail');
});
test('wire rejects arbitrary execution, credentials on remote, missing consent and control characters',()=>{
 for(const bad of [request('prepare',{target:{kind:'ops'},mode:'conversation'}),{...request('capabilities'),path:'/tmp'},request('submit',{sessionId:'voice_fixture',draftId:'draft_fixture',text:'a\x1bb',inputReady:true})])expect(()=>normalizeVoiceRequest(bad)).toThrow();
 expect(workspaceScope('voice')).toBe('voice.use');
 const outer=(voice:VoiceRequest)=>({operation:'workspace',requestId:voice.requestId,targetId:'project_fixture',workspace:{action:'voice',voice}});
 expect(()=>normalizeMobileWorkspaceRequest(outer(request('configure',{apiKey:'x'.repeat(30)})))).toThrow();
 expect(()=>normalizeMobileWorkspaceRequest(outer(request('connect',{sessionId:'voice_fixture',sdp:'v=0'})))).toThrow();
 expect(()=>normalizeMobileWorkspaceRequest(outer(request('prepare',{target:{kind:'workroom',targetId:'other_fixture',sessionId:'session_fixture'},mode:'dictation',consent:true})))).toThrow();
 expect(()=>normalizeVoiceResponse({configured:true,apiKey:'secret'})).toThrow();
 expect(normalizeVoiceResponse({session:{id:'voice_fixture',state:'active',mode:'conversation',label:'old Mac',draft:null,notice:'active',expiresAt:Date.now()+1000}}).session?.provider).toBe('openai');
 expect(()=>normalizeVoiceResponse({session:{id:'voice_fixture',state:'active',mode:'conversation',label:'Mac',draft:null,notice:'active',expiresAt:Date.now()+1000,openedWorkroom:{kind:'workroom',eventId:'event_fixture_123',label:'project',targetId:'target_fixture_123',sessionId:'session_fixture_123',agent:'codex',path:'/secret'}}})).toThrow();
});
test('capability check never reads Keychain; prepare admission and target ownership are single flight',async()=>{
 const f=fixture();await f.perform(request('capabilities'));expect(f.stats().keyReads).toBe(0);
 const r=request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true});
 const [a,b]=await Promise.all([f.perform(r),f.perform(r)]);expect(a).toEqual(b);
 await expect(f.perform({...r,mode:'dictation'})).rejects.toThrow();
 await expect(f.prepare()).rejects.toThrow();
 await expect(f.prepare('dictation',{owner:'remote-device',active:()=>true})).rejects.toThrow();
 expect(f.stats().connected).toBe(0);
});
test('late provider completion after stop closes connection and cannot resurrect session',async()=>{
 let release!:()=>void;const f=fixture({delay:new Promise<void>(r=>{release=r;})});const sessionId=await f.prepare();
 const connection=f.perform(request('connect',{sessionId,sdp:'v=0'}));await settle();
 await f.perform(request('stop',{sessionId}));release();await expect(connection).rejects.toThrow();
 expect(f.stats().closed).toBe(1);expect((await f.perform(request('state',{sessionId}))).session!.state).toBe('ended');
});
test('dictation accumulates concurrent finals, never sends before review, deduplicates submitted receipt',async()=>{
 const f=fixture(),sessionId=await f.prepare();await f.perform(request('connect',{sessionId,sdp:'v=0'}));
 f.event({type:'conversation.item.input_audio_transcription.completed',item_id:'one',transcript:'첫 문장'});
 f.event({type:'conversation.item.input_audio_transcription.completed',item_id:'two',transcript:'둘째 문장'});
 f.event({type:'conversation.item.input_audio_transcription.completed',item_id:'two',transcript:'중복'});await settle();
 const s=(await f.perform(request('state',{sessionId}))).session!;expect(s.draft!.text).toBe('첫 문장\n둘째 문장');expect(f.stats().sends).toBe(0);
 const submit=request('submit',{sessionId,draftId:s.draft!.id,text:s.draft!.text,inputReady:true});
 await Promise.all([f.perform(submit),f.perform(submit)]);expect(f.stats().sends).toBe(1);
 await expect(f.perform({...submit,text:'changed'})).rejects.toThrow();
});
test('uncertain send has a rejected receipt and cannot replay the same request',async()=>{
 const f=fixture({send:async()=>{throw Error('lost receipt');}}),sessionId=await f.prepare();await f.perform(request('connect',{sessionId,sdp:'v=0'}));
 f.event({type:'conversation.item.input_audio_transcription.completed',item_id:'one',transcript:'지시'});await settle();
 const draft=(await f.perform(request('state',{sessionId}))).session!.draft!;
 const r=request('submit',{sessionId,draftId:draft.id,text:draft.text,inputReady:true});await expect(f.perform(r)).rejects.toThrow('lost receipt');await expect(f.perform(r)).rejects.toThrow('lost receipt');expect(f.stats().sends).toBe(1);
});
test('conversation submit observes only the reviewed workroom result and asks the provider to explain it',async()=>{
 const f=fixture({observe:async()=>({state:'observed-output',completed:false,partial:true,nextCursor:42,output:'실제 채팅 결과'})});
 const sessionId=await f.prepare('conversation');await f.perform(request('connect',{sessionId,sdp:'v=0'}));
 f.event({type:'response.function_call_arguments.done',call_id:'call_observe',name:'prepare_instruction',arguments:JSON.stringify({text:'테스트 실행'})});await settle();
 const draft=(await f.perform(request('state',{sessionId}))).session!.draft!;
 await f.perform(request('submit',{sessionId,draftId:draft.id,text:draft.text,inputReady:true}));await settle();
 const followup=f.outputs.find((event:any)=>event.type==='conversation.item.create'&&event.item?.type==='message') as any;
 expect(followup.item.content[0].text).toContain('실제 채팅 결과');
 expect(followup.item.content[0].text).toContain('completed:false는 출력 관찰이 이어진다는 뜻');
 expect(followup.item.content[0].text).toContain('기억 저장만 보류된 것인지 원래 지시도 실패했는지 구분');
 expect(f.outputs.some((event:any)=>event.type==='response.create')).toBe(true);
});
test('conversation keeps observing a slow Workroom and relays its later result',async()=>{
 let reads=0;
 const f=fixture({observe:async()=>{
  reads++;
  return {state:'observed-output',completed:reads>20,partial:reads<=20,nextCursor:reads>20?41:40,output:reads===1?'작업 시작':reads===21?'창 종료 완료':''};
 }});
 const sessionId=await f.prepare('conversation');await f.perform(request('connect',{sessionId,sdp:'v=0'}));
 f.event({type:'response.function_call_arguments.done',call_id:'call_slow',name:'prepare_instruction',arguments:JSON.stringify({text:'창 닫아'})});await settle();
 const draft=(await f.perform(request('state',{sessionId}))).session!.draft!;
 await f.perform(request('submit',{sessionId,draftId:draft.id,text:draft.text,inputReady:true}));
 for(let i=0;i<20&&reads<21;i++)await settle();
 expect(reads).toBeGreaterThan(20);
 const messages=f.outputs.filter((event:any)=>event.type==='conversation.item.create'&&event.item?.type==='message') as any[];
 expect(messages.some(event=>event.item.content[0].text.includes('창 종료 완료'))).toBe(true);
 expect(messages.some(event=>event.item.content[0].text.includes('완료했다고 보고하면 그 사실을 전달'))).toBe(true);
});
test('target invalidation and expiry close only voice; owner mismatch cannot inspect or stop',async()=>{
 const f=fixture(),sessionId=await f.prepare();await f.perform(request('connect',{sessionId,sdp:'v=0'}));
 await expect(f.perform(request('stop',{sessionId}),{owner:'stranger',active:()=>true})).rejects.toThrow();expect(f.stats().closed).toBe(0);
 f.invalidate();expect((await f.perform(request('state',{sessionId}))).session!.state).toBe('failed');expect(f.stats().closed).toBe(1);expect(f.stats().sends).toBe(0);
 const g=fixture(),id=await g.prepare();g.advance(15*60000);expect((await g.perform(request('state',{sessionId:id}))).session!.state).toBe('failed');
});
test('remote SDP roundtrip stays within strict workspace envelopes and preserves host ownership',async()=>{
 const f=fixture(),sessionId=await f.prepare();let largest=0;
 const transport=remoteVoiceTransport(async raw=>{
  const r=normalizeMobileWorkspaceRequest(raw);largest=Math.max(largest,JSON.stringify(r).length);
  return normalizeMobileWorkspaceResult({kind:'workspace',action:'voice',voice:await f.perform(r.workspace.voice!)});
 },'project_fixture');
 const answer=await transport(request('connect',{sessionId,sdp:'v=0\r\n'+'a'.repeat(13000)}));expect(answer.sdp).toBe('v=0\r\n'+'x'.repeat(9000));expect(largest).toBeLessThan(8500);expect(f.stats().connected).toBe(1);
 await expect(f.perform(request('signal.append',{sessionId,part:0,parts:1,chunk:'changed'}))).rejects.toThrow();
});
test('new mobile diagnostics fall back once to the legacy state wire without a false report',async()=>{
 const f=fixture(),sessionId=await f.prepare();
 const reads:boolean[]=[];
 let reports=0;
 const voice=remoteVoiceTransport(async message=>{
  const request=message.workspace.voice!;
  reads.push(request.includeFailureAreas===true);
  if(request.includeFailureAreas)throw Error('지원하지 않는 음성 요청입니다.');
  return {kind:'workspace',action:'voice',voice:await f.perform(request)};
 },'project_fixture',()=>{reports++;},()=>true);
 expect((await voice(request('state',{sessionId}))).session?.id).toBe(sessionId);
 expect((await voice(request('state',{sessionId}))).session?.id).toBe(sessionId);
 expect(reads).toEqual([true,false,false]);
 expect(reports).toBe(0);
});
test('admitted remote voice connects before held diagnostics and collects them on the normal state poll',async()=>{
 const f=fixture(),reads:VoiceRequest[]=[],stages:string[]=[];
 const phone={owner:'diagnostic-wire-phone',active:()=>true};
 let releaseDiagnostics!:()=>void;
 const diagnosticGate=new Promise<void>(resolve=>{releaseDiagnostics=resolve;});
 const voice=remoteVoiceTransport(async message=>{
  const {request:decoded}=normalizeRemoteTerminalRequest({type:'terminal.request',sessionToken:'a'.repeat(43),request:message});
  if(decoded.operation!=='workspace')throw Error('Expected a workspace envelope');
  const incoming=decoded.workspace.voice!;
  reads.push(incoming);
  if(incoming.action==='state')await diagnosticGate;
  const body={kind:'workspace',action:'voice',voice:await f.perform(incoming,phone)};
  const result=normalizeRemoteTerminalResult({type:'terminal.result',requestId:message.requestId,ok:true,body});
  return normalizeMobileWorkspaceResult(result.body);
 },'project_fixture',()=>{},()=>true,{enabled:()=>true,report:stage=>stages.push(stage)});
 expect((await f.perform(request('capabilities'),phone)).prepareDiagnostics).toBeUndefined();
 expect((await voice(request('capabilities'))).prepareDiagnostics).toBe(true);
 const start=voice(request('prepare',{target:{kind:'workroom',targetId:'project_fixture',sessionId:'terminal_fixture'},mode:'conversation',consent:true}))
  .then(async({session})=>{
   await voice(request('connect',{sessionId:session!.id,sdp:'v=0'}));
   return session!.id;
  });
 try{
  const sessionId=await Promise.race([start,new Promise<null>(resolve=>setImmediate(()=>resolve(null)))]);
  expect(sessionId).not.toBeNull();
  expect(f.stats().connected).toBe(1);
  expect(reads.filter(incoming=>incoming.action==='prepare')).toMatchObject([{includeFailureAreas:true,includeActivity:true}]);
  expect(reads.filter(incoming=>incoming.action==='state')).toEqual([]);
  expect(stages).toEqual(['call-opened']);
  const poll=voice(request('state',{sessionId:sessionId!}));
  expect(reads.filter(incoming=>incoming.action==='state')).toMatchObject([
   {sessionId,includeFailureAreas:true,includeActivity:true},
  ]);
  releaseDiagnostics();
  expect((await poll).session?.state).toBe('active');
 }finally{releaseDiagnostics();await start;}
});
test('a legacy probe refusal retries only the read and keeps prepare on the original wire',async()=>{
 const f=fixture(),reads:VoiceRequest[]=[];
 const phone={owner:'legacy-diagnostic-wire-phone',active:()=>true};
 const voice=remoteVoiceTransport(async message=>{
  const incoming=message.workspace.voice!;
  reads.push(incoming);
  if(incoming.prepareDiagnostics||incoming.action==='prepare'&&(incoming.includeFailureAreas||incoming.includeActivity))
   throw Object.assign(Error('터미널 요청 형식이 올바르지 않습니다.'),{code:AI_TERMINAL_REQUEST_INVALID_CODE});
  return {kind:'workspace',action:'voice',voice:await f.perform(incoming,phone)};
 },'project_fixture',()=>{},()=>true);
 const probe=request('capabilities');
 expect((await voice(probe)).configured).toBe(true);
 expect((await voice(request('capabilities'))).configured).toBe(true);
 const prepare=request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true});
 expect((await voice(prepare)).session?.state).toBe('prepared');
 expect(reads.slice(0,2)).toEqual([{...probe,prepareDiagnostics:true},probe]);
 expect(reads.map(incoming=>[incoming.action,incoming.prepareDiagnostics,incoming.includeFailureAreas])).toEqual([
  ['capabilities',true,undefined],['capabilities',undefined,undefined],['capabilities',undefined,undefined],
  ['prepare',undefined,undefined],['state',undefined,true],
 ]);
 expect(reads.find(incoming=>incoming.action==='prepare')).toEqual(prepare);
 expect(f.stats().keyReads).toBe(0);
});
test.each(['stopped','failed','replaced','opted out'] as const)('late remote diagnostics are discarded after %s',async end=>{
 const previous='voice_fixture_previous',next='voice_fixture_next';
 const stages:string[]=[],reports:string[]=[];
 const snapshot=(id:string,state:VoiceSnapshot['state']):VoiceResponse=>({
  session:{id,state,mode:'conversation',provider:'openai',label:'fixture',draft:null,notice:'',expiresAt:1000},
 });
 let releaseOld!:(result:VoiceResponse)=>void;
 const held=new Promise<VoiceResponse>(resolve=>{releaseOld=resolve;});
 let holdOld=false,failed=false,admitted=0,consent=true;
 const voice=remoteVoiceTransport(async message=>{
  const incoming=message.workspace.voice!;
  const id=incoming.sessionId!;
  let result:VoiceResponse;
  if(incoming.action==='prepare')result=snapshot(++admitted===1?previous:next,'prepared');
  else if(incoming.action==='stop')result=snapshot(id,'ended');
  else if(holdOld&&id===previous){holdOld=false;result=await held;}
  else if(failed&&id===previous)result={...snapshot(id,'failed'),failureAreas:['voice-connection'],activity:[]};
  else result={...snapshot(id,'active'),failureAreas:[],activity:id===next?['result-completed']:[]};
  return {kind:'workspace',action:'voice',voice:result};
 },'project_fixture',area=>reports.push(area),()=>consent,{enabled:()=>consent,report:stage=>stages.push(stage)});
 const prepare=()=>voice(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}));
 await prepare();
 holdOld=true;
 const late=voice(request('state',{sessionId:previous}));
 if(end==='stopped')await voice(request('stop',{sessionId:previous}));
 if(end==='failed'){
  failed=true;
  await voice(request('state',{sessionId:previous}));
 }
 if(end==='replaced')await prepare();
 if(end==='opted out')consent=false;
 releaseOld({...snapshot(previous,'active'),failureAreas:['voice-option'],activity:['instruction-running']});
 await late;
 consent=true;
 if(end!=='replaced')await prepare();
 await voice(request('state',{sessionId:next}));
 expect(reports).toEqual(end==='failed'?['voice-connection']:[]);
 expect(stages).toEqual(['call-opened','call-opened','result-completed']);
});
test.each([true,false])('an early provider disconnect reports from the phone only when diagnostics are enabled (%s)',async consent=>{
 const f=fixture(),phone={owner:'diagnostic-fixture-phone',active:()=>true};
 const reads:VoiceRequest[]=[];const reports:string[]=[];
 const voice=remoteVoiceTransport(async message=>{
  const incoming=message.workspace.voice!;
  reads.push(incoming);
  return {kind:'workspace',action:'voice',voice:await f.perform(incoming,phone)};
 },'project_fixture',area=>reports.push(area),()=>consent);
 await voice(request('capabilities'));
 reads.length=0;
 const prepared=await voice(request('prepare',{target:{kind:'workroom',targetId:'project_fixture',sessionId:'terminal_fixture'},mode:'conversation',consent:true}));
 const sessionId=prepared.session!.id;
 expect(reads.map(({action,includeFailureAreas})=>[action,includeFailureAreas])).toEqual([['prepare',consent?true:undefined]]);
 await voice(request('connect',{sessionId,sdp:'v=0'}));
 f.inputs[0]!.onDisconnect();
 await settle();
 expect((await voice(request('state',{sessionId}))).session?.state).toBe('failed');
 await voice(request('state',{sessionId}));
 expect(reads.filter(incoming=>incoming.action==='state').map(incoming=>incoming.includeFailureAreas)).toEqual([
  consent?true:undefined,undefined,
 ]);
 expect(reports).toEqual(consent?['voice-connection']:[]);
});
test('the last mobile voice poll reports each known failure category once',async()=>{
 const sessionId='fixture-terminal-voice';
 const reports:string[]=[];
 let consent=false;
 const voice=remoteVoiceTransport(async message=>{
  const query=message.workspace.voice!;
  return {kind:'workspace',action:'voice',voice:{
   session:{id:sessionId,state:'failed',mode:'conversation',provider:'openai',label:'private fixture',draft:null,notice:'private diagnostic details',expiresAt:Date.now()},
   ...(query.includeFailureAreas?{failureAreas:['voice-option','voice-result','voice-configuration']}:{})}};
 },'project_fixture',(area,error)=>reports.push(area+':'+(error as Error).message),()=>consent);
 await voice(request('state',{sessionId}));
 expect(reports).toEqual([]);
 consent=true;
 await voice(request('state',{sessionId}));
 await voice(request('state',{sessionId}));
 expect(reports).toEqual(['voice-option:Remote voice operation failed','voice-result:Remote voice operation failed','voice-configuration:Remote voice operation failed']);
});
test('provider tool calls are bounded, deduplicated and staged for a person',async()=>{
 const f=fixture(),sessionId=await f.prepare('conversation');await f.perform(request('connect',{sessionId,sdp:'v=0'}));
 const event={type:'response.function_call_arguments.done',call_id:'call_fixture',name:'prepare_instruction',arguments:JSON.stringify({text:'테스트 실행'})};f.event(event);f.event(event);await settle();
 expect(f.stats().sends).toBe(0);expect(f.outputs.filter(e=>e.type==='conversation.item.create')).toHaveLength(1);
 expect((await f.perform(request('state',{sessionId}))).session!.draft!.text).toBe('테스트 실행');
});
test('tool output waits for the active spoken response to finish before requesting the next response',async()=>{
 const f=fixture(),sessionId=await f.prepare('conversation');await f.perform(request('connect',{sessionId,sdp:'v=0'}));
 (f.binding as any).tools=[{name:'inspect',description:'inspect',parameters:{type:'object',properties:{},additionalProperties:false}}];
 f.event({type:'response.created'});f.event({type:'response.function_call_arguments.done',call_id:'call_wait',name:'inspect',arguments:'{}'});await settle();
 expect(f.outputs.some((event:any)=>event.type==='conversation.item.create')).toBe(true);expect(f.outputs.some((event:any)=>event.type==='response.create')).toBe(false);
 f.event({type:'response.done'});expect(f.outputs.filter((event:any)=>event.type==='response.create')).toHaveLength(1);
});

test('remote voice requires its own grant in addition to terminal or record access',async()=>{
 const {createMobileWorkspaceGateway}=await import('../src/mobileWorkspaceGateway');let enabled=false,called=0;
 const gateway=createMobileWorkspaceGateway({terminal:async()=>({}),active:()=>true,resolve:async()=>[{controlId:'project_fixture',runtimeTargetId:'registered_fixture'}],consent:async()=>({targetIds:new Set(['registered_fixture']),workspaceScopes:enabled?['voice.use']:['records.read'],isActive:()=>true,requestOwner:'device_fixture'}),perform:async()=>{called++;return {kind:'workspace',action:'voice',voice:{configured:true}};}});
 const voice=request('capabilities');const r=normalizeMobileWorkspaceRequest({operation:'workspace',requestId:voice.requestId,targetId:'project_fixture',workspace:{action:'voice',voice}});
 await expect(gateway(r,[],'owner_fixture')).rejects.toThrow();expect(called).toBe(0);enabled=true;expect(await gateway(r,[],'owner_fixture')).toEqual({kind:'workspace',action:'voice',voice:{configured:true}});expect(called).toBe(1);
});

test('the mobile gateway gives peer OPS authority only to the approved device on the current OPS target',async()=>{
 const {createMobileWorkspaceGateway}=await import('../src/mobileWorkspaceGateway');
 let peer=false,ops='registered_ops';
 const forwarded:(boolean|undefined)[]=[];
 const gateway=createMobileWorkspaceGateway({terminal:async()=>({}),active:()=>true,opsRuntimeTargetId:()=>ops,
   resolve:async()=>[{controlId:'project_ops',runtimeTargetId:'registered_ops'},{controlId:'project_dev',runtimeTargetId:'registered_dev'}],
   consent:async()=>({targetIds:new Set(['registered_ops','registered_dev']),workspaceScopes:peer?['voice.use','voice.remote-ops']:['voice.use'],isActive:()=>true,requestOwner:'device_fixture'}),
   perform:async(_request,_target,_owner,_active,_test,_targets,access)=>{forwarded.push(access?.voiceRemoteOps);return {kind:'workspace',action:'voice',voice:{configured:true}};}});
 const call=(targetId:string)=>{
   const voice=request('capabilities');
   return gateway(normalizeMobileWorkspaceRequest({operation:'workspace',requestId:voice.requestId,targetId,workspace:{action:'voice',voice}}),[],'owner_fixture');
 };
 await call('project_ops');
 peer=true;await call('project_ops');
 await call('project_dev');
 ops='replacement_ops';await call('project_ops');
 expect(forwarded).toEqual([undefined,true,undefined,undefined]);
});

test('slow remote connection starts a fresh heartbeat window when media becomes active',async()=>{
 let release!:()=>void;const f=fixture({delay:new Promise<void>(r=>{release=r;})}),sessionId=await f.prepare();
 const connecting=f.perform(request('connect',{sessionId,sdp:'v=0'}));await settle();f.advance(30_000);release();await connecting;
 await Bun.sleep(3100);expect((await f.perform(request('state',{sessionId}))).session!.state).toBe('active');expect(f.stats().closed).toBe(0);
});

test('conversation receives bound current context before provider connects; missing context fails closed',async()=>{
 const f=fixture();(f.binding as any).context=async()=>({kind:'workroom',project:'한울 프로젝트',agent:'claude',output:'현재 로그인 오류를 수정 중'});
 const sessionId=await f.prepare('conversation');await f.perform(request('connect',{sessionId,sdp:'v=0'}));
 expect((f.inputs[0] as any).context).toContain('한울 프로젝트');expect((f.inputs[0] as any).context).toContain('로그인 오류');
 const g=fixture();(g.binding as any).context=async()=>{throw Error('문맥 읽기 실패');};const id=await g.prepare('conversation');
 await expect(g.perform(request('connect',{sessionId:id,sdp:'v=0'}))).rejects.toThrow('문맥');expect(g.stats().connected).toBe(0);
});

test('OPS voice instructions teach spoken AI names, target calls and the app/folder route; workroom voice does not',async()=>{
 const inputs:VoiceProviderInput[]=[],outputs:Record<string,any>[]=[];let event:VoiceProviderInput['onEvent']=()=>{};const requested:unknown[]=[];
 const ops:VoiceResolvedTarget={label:'AgentsToZ OPS',key:'ops-fixture',validate:async()=>{},tools:[],run:async()=>({}),
  reviewOps:async agent=>{requested.push(agent);return {label:'AgentsToZ-Control · agy',agent:'agy',reused:true,send:async()=>{}};}};
 const host=new VoiceSessionHost({wait:async()=>{},credentials:{status:()=>({configured:true,model:'gpt-realtime-2.1',voice:'marin'}),key:async()=>'test-only',configure:async()=>({})},bind:async()=>ops,
  provider:async i=>{inputs.push(i);event=i.onEvent;return {sdp:'v=0',send:e=>outputs.push(e),close:async()=>{}};}});hosts.push(host);
 const sessionId=(await host.perform(request('prepare',{target:{kind:'ops'},mode:'conversation',consent:true}),authority)).session!.id;
 await host.perform(request('connect',{sessionId,sdp:'v=0'}),authority);
 const instructions=inputs[0]!.instructions;
 expect(instructions).toContain(VOICE_AGENT_NAME_GUIDANCE);expect(instructions).toContain(VOICE_TARGET_CALL_GUIDANCE);
 expect(instructions).toContain('안티그래비티');expect(instructions).toContain('바이브2 → vibe2');
 // 「<프로젝트> 열어」 is a delegate now; only app/folder/dashboard openings go to the OPS workroom.
 expect(instructions).not.toContain('등록 프로젝트 열기');
 event({type:'response.function_call_arguments.done',call_id:'call_ops_agy',name:'prepare_ops_instruction',arguments:JSON.stringify({text:'vibe2 폴더를 열어 줘',agent:'agy'})});await settle();
 expect(requested).toEqual(['agy']);
 const result=JSON.parse(outputs.find(e=>e.item?.call_id==='call_ops_agy')!.item.output);
 expect(result).toMatchObject({state:'awaiting-user',target:'AgentsToZ-Control · agy',agent:'agy',reused:true});
 await host.perform(request('discard',{sessionId,draftId:(await host.perform(request('state',{sessionId}),authority)).session!.draft!.id}),authority);
 event({type:'response.function_call_arguments.done',call_id:'call_ops_bad',name:'prepare_ops_instruction',arguments:JSON.stringify({text:'열어',agent:'gpt'})});await settle();
 expect(requested).toEqual(['agy']);
 expect(JSON.parse(outputs.find(e=>e.item?.call_id==='call_ops_bad')!.item.output).error).toContain('워크룸 AI');
 const w=fixture();await w.perform(request('connect',{sessionId:await w.prepare('conversation'),sdp:'v=0'}));
 expect(w.inputs[0]!.instructions).not.toContain(VOICE_AGENT_NAME_GUIDANCE);
});

test('Gemini sessions use PCM actions while preserving target context and review tools',async()=>{
 let providerInput:VoiceProviderInput|undefined,appended:string[]=[];let ended=0;
 const binding:VoiceResolvedTarget={label:'Gemini 프로젝트 · claude',key:'gemini-binding',validate:async()=>{},tools:[],run:async()=>({}),context:async()=>({project:'Gemini 프로젝트',task:'현재 작업'}),review:async()=>({label:'Gemini 프로젝트 · claude',send:async()=>{}})};
 const host=new VoiceSessionHost({credentials:{status:()=>({configured:false}),key:async()=>'',configure:async()=>({})},gemini:{status:()=>({configured:true,model:'gemini-live-fixture'}),key:async()=> 'gemini-secret',configure:async()=>{},provider:async input=>{providerInput=input;return {sdp:'',send:()=>{},appendAudio:data=>appended.push(data),endAudio:()=>{ended++;},readMedia:async()=>[{kind:'input-transcript',text:'한영 mixed terms',final:true}],close:async()=>{}};}},bind:async()=>binding});hosts.push(host);
 const prepared=await host.perform(request('prepare',{provider:'gemini',target:{kind:'workroom',targetId:'project_fixture',sessionId:'terminal_fixture'},mode:'conversation',consent:true}),authority);expect(prepared.session?.provider).toBe('gemini');
 const connected=await host.perform(request('media.connect',{sessionId:prepared.session!.id}),authority);expect(connected.session?.state).toBe('active');expect(providerInput?.context).toContain('현재 작업');expect(providerInput?.tools.map(t=>t.name)).toContain('prepare_instruction');
 const streamed=await host.perform(request('media.append',{sessionId:prepared.session!.id,audio:'AQI='}),authority);expect(appended).toEqual(['AQI=']);expect(streamed.media?.[0]).toMatchObject({kind:'input-transcript'});
 await host.perform(request('media.end',{sessionId:prepared.session!.id}),authority);expect(ended).toBe(1);
 await expect(host.perform(request('connect',{sessionId:prepared.session!.id,sdp:'v=0'}),authority)).rejects.toThrow('WebRTC');
});

test('failed Gemini media returns its original notice without reconnecting or executing input, only to its authorized owner',async()=>{
 for(const providerNotice of [undefined,'Gemini Live 사용량 한도에 도달했습니다. 사용량을 확인한 뒤 다시 연결하세요.']){
  let input:VoiceProviderInput|undefined,active=true,valid=true,connections=0,reads=0,appends=0,ends=0,closed=0;
  const owner:VoiceAuthority={owner:'gemini-owner-fixture',active:()=>active,allowedTargets:new Set(['project_fixture'])};
  const binding:VoiceResolvedTarget={label:'Gemini 프로젝트',key:'gemini-failed-fixture',validate:async()=>{if(!valid)throw Error('project changed');},tools:[],run:async()=>({})};
  const host=new VoiceSessionHost({credentials:{status:()=>({configured:false}),key:async()=>'',configure:async()=>({})},gemini:{status:()=>({configured:true,model:'gemini-live-fixture'}),key:async()=>'test-only',configure:async()=>{},provider:async value=>{input=value;connections++;return {sdp:'',send:()=>{},appendAudio:()=>{appends++;},endAudio:()=>{ends++;},readMedia:async()=>{reads++;return [];},close:async()=>{closed++;}};}},bind:async()=>binding});hosts.push(host);
  const sessionId=(await host.perform(request('prepare',{provider:'gemini',target:{kind:'workroom',targetId:'project_fixture',sessionId:'terminal_fixture'},mode:'conversation',consent:true}),owner)).session!.id;
  await host.perform(request('media.connect',{sessionId}),owner);
  input!.onDisconnect(providerNotice);await settle();
  const notice=providerNotice??'Gemini Live 연결이 끊겼습니다. 지시는 자동 재전송하지 않습니다.';
  expect((await host.perform(request('state',{sessionId}),owner)).session).toMatchObject({state:'failed',notice});
  const providerReads=reads;
  for(const action of ['media.read','media.append','media.end','media.connect'] as const){
   expect(await host.perform(request(action,{sessionId,...(action==='media.append'?{audio:'AAAA'}:{})}),owner)).toMatchObject({session:{state:'failed',notice},media:[]});
  }
  expect({connections,reads,appends,ends,closed}).toEqual({connections:1,reads:providerReads,appends:0,ends:0,closed:1});
  await expect(host.perform(request('media.read',{sessionId}),{...owner,owner:'another-owner-fixture'})).rejects.toThrow('이 연결');
  await expect(host.perform(request('media.read',{sessionId}),{...owner,allowedTargets:new Set()})).rejects.toThrow('프로젝트');
  valid=false;await expect(host.perform(request('media.append',{sessionId,audio:'AAAA'}),owner)).rejects.toThrow('project changed');valid=true;
  active=false;await expect(host.perform(request('media.read',{sessionId}),owner)).rejects.toThrow('권한');
 }
});

test('a Gemini handshake failure stays available after connect rejects without retrying its provider',async()=>{
 const notice='Gemini API 키가 유효하지 않거나 접근 권한이 없습니다. API 키를 확인해 다시 등록하세요. (WebSocket 1007)';
 let connections=0;
 const host=new VoiceSessionHost({credentials:{status:()=>({configured:false}),key:async()=>'',configure:async()=>({})},gemini:{status:()=>({configured:true,model:'gemini-live-fixture'}),key:async()=>'test-only',configure:async()=>{},provider:async()=>{connections++;throw Error(notice);}},bind:async()=>({label:'Gemini 프로젝트',key:'gemini-handshake-fixture',validate:async()=>{},tools:[],run:async()=>({})})});hosts.push(host);
 const sessionId=(await host.perform(request('prepare',{provider:'gemini',target:{kind:'workroom',targetId:'project_fixture',sessionId:'terminal_fixture'},mode:'conversation',consent:true}),authority)).session!.id;
 await expect(host.perform(request('media.connect',{sessionId}),authority)).rejects.toThrow(notice);
 expect((await host.perform(request('state',{sessionId}),authority)).session).toMatchObject({state:'failed',notice});
 expect(await host.perform(request('media.read',{sessionId}),authority)).toMatchObject({session:{state:'failed',notice},media:[]});
 expect(connections).toBe(1);
});

test('phone Live activity reports only exact consented stages and discards stages after opt-out', async () => {
 const stages:string[]=[];
 const phone={owner:'activity-fixture-phone',active:()=>true};
 let consent=true;
 let observations=0;
 const f=fixture({observe:async()=>++observations===1
  ?{state:'running',completed:false}
  :{state:'completed',completed:true,observationFinished:true,output:'private fixture result'}});
 const transport=remoteVoiceTransport(async message=>({
  kind:'workspace',action:'voice',voice:await f.perform(message.workspace.voice!,phone),
 }),'project_fixture',undefined,undefined,{enabled:()=>consent,report:stage=>stages.push(stage)});
 const {session}=await transport(request('prepare',{target:{kind:'workroom',targetId:'project_fixture',sessionId:'terminal_fixture'},mode:'conversation',consent:true}));
 const sessionId=session!.id;
 await transport(request('connect',{sessionId,sdp:'v=0'}));
 f.event({type:'response.function_call_arguments.done',call_id:'activity_instruction',name:'prepare_instruction',arguments:JSON.stringify({text:'private fixture request'})});
 await settle();
 const draft=(await transport(request('state',{sessionId}))).session!.draft!;
 await transport(request('submit',{sessionId,draftId:draft.id,text:draft.text,inputReady:true}));
 await settle();
 await transport(request('state',{sessionId}));
 await transport(request('state',{sessionId}));
 expect(stages).toEqual(['call-opened','instruction-accepted','instruction-running','result-completed']);
 consent=false;
 expect((await transport(request('state',{sessionId}))).activity).toBeUndefined();
 consent=true;
 expect((await transport(request('state',{sessionId}))).activity).toEqual([]);
 expect(JSON.stringify(stages)).not.toContain('private fixture');
});

test('a trust menu already on screen is said once with what it waits for, never answered by the host (P0-a 2026-11-28)',async()=>{
 let reads=0;
 const f=fixture({observe:async()=>{
  reads++;
  return reads<=3?{state:'observed-output',completed:false,partial:true,nextCursor:1,output:'',awaitingAnswer:true,question:'Hooks need review / 12 hooks are new or changed. / › 1. Review hooks / 2. Trust all and continue'}
   :{state:'observed-output',completed:true,partial:false,nextCursor:2,output:'완료'};
 }});
 const sessionId=await f.prepare('conversation');await f.perform(request('connect',{sessionId,sdp:'v=0'}));
 f.event({type:'response.function_call_arguments.done',call_id:'call_hooks',name:'prepare_instruction',arguments:JSON.stringify({text:'오르카에서 새 프로젝트 열어'})});await settle();
 const draft=(await f.perform(request('state',{sessionId}))).session!.draft!;
 await f.perform(request('submit',{sessionId,draftId:draft.id,text:draft.text,inputReady:true}));
 for(let i=0;i<10&&reads<2;i++)await settle();
 const snapshot=(await f.perform(request('state',{sessionId}))).session!;
 expect(snapshot.notice).toContain('훅 신뢰 확인을 기다려요');
 for(let i=0;i<20&&reads<4;i++)await settle();
 const asked=(f.outputs as any[]).filter(event=>event.type==='conversation.item.create'&&String(event.item?.content?.[0]?.text).includes('"state":"needs-answer"'));
 expect(asked).toHaveLength(1);
 expect(asked[0].item.content[0].text).toContain('사용자 대신 고르거나');
});
