import {OPS_VOICE_RECOVERY_AMBIGUOUS} from '../../../src/opsSentLedgerModel';
import React from 'react';import {createRoot} from 'react-dom/client';
import {VoiceButton,VoiceSentReceipt} from '../../../src/VoiceSessionPanel';import {PASEO_LAUNCH_VOICE_DRAFT_PREFIX,isPaseoLaunchVoiceDraft,VOICE_SENT_NOTICE} from '../../../src/voiceSessionProtocol';import {AgentsToZVoiceDock} from '../../../src/components/AgentsToZVoiceDock';import {voiceMediaClient} from '../../../src/voiceMediaClient';
import type {VoiceRequest,VoiceResponse,VoiceSnapshot} from '../../../src/voiceSessionProtocol';
import {createVoiceOpsReceiptRefStore,remoteVoiceTransport} from '../../../src/voiceSessionClient';
import {AI_TERMINAL_REQUEST_INVALID_CODE} from '../../../src/aiTerminalProtocol';
const f=window as any;f.requests=[];f.trackStops=0;f.captureRequests=0;f.replaced=0;f.sends=0;f.client=voiceMediaClient;f.deny=false;f.loseReceipt=false;f.targetChanges=0;f.olderMac=false;
window.addEventListener('agentstoz:voice-target-change',()=>f.targetChanges++);
function startupGate(stage:string){
 if(!f.holdStartup?.includes(stage))return;
 return new Promise<void>(resolve=>{(f.releaseStartup??={})[stage]=resolve;});
}
const track={stop(){f.trackStops++},onended:null};
Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>{f.captureRequests++;if(f.deny)throw Error('마이크 권한이 거부되었습니다.');const gate=startupGate('microphone');if(gate)await gate;return {getTracks:()=>[track]};}},configurable:true});
class Channel extends EventTarget {
 readyState='open';onmessage:any;onclose:any;send(){}
 constructor(){
  super();
  const opening=startupGate('channel');
  if(opening){
   this.readyState='connecting';
   void opening.then(()=>{if(this.readyState==='connecting'){this.readyState='open';this.dispatchEvent(new Event('open'));}});
  }
 }
 close(){this.readyState='closed';}
}
class Peer {constructor(){f.peer=this;}connectionState='connected';onconnectionstatechange:any;ontrack:any;addTrack(){}addTransceiver(){return {sender:{track:null,replaceTrack:async()=>{f.replaced++;}}};}getSenders(){return [{track:null,replaceTrack:async()=>{f.replaced++;}}];}createDataChannel(){const channel=new Channel();f.emit=(e:any)=>channel.onmessage?.({data:JSON.stringify(e)});return channel;}async createOffer(){return {type:'offer',sdp:'v=0'}}async setLocalDescription(){}async setRemoteDescription(){f.answerApplied=true;}close(){this.connectionState='closed'}}
f.RTCPeerConnection=Peer;
let session:VoiceSnapshot,receipt:string|null=null;
// Fixed synthetic host answers. The real dock still has to parse and validate the exact text.
const kakaoFixture=new URLSearchParams(location.search).has('kakao-fixture');
const kakaoReplies=new Map<string,VoiceResponse>([
 ['카톡에서 가림에게 “테스트”라고 보내',{handsNotice:'핸즈 · 「가림」 채팅방을 찾지 못했습니다.',handsKakao:'recipient'}],
 ['가람에게 카톡보내 테스트라고',{handsNotice:'핸즈 · 받는 사람과 내용을 확인하세요. 아직 보내지 않았습니다.',handsKakao:'review'}],
 ['카톡에서 가람에게 "테스트"라고 보내',{handsNotice:'핸즈 · 모의 채팅방 「가람」에서 전송을 확인했습니다.'}],
]);
async function transport(r:VoiceRequest):Promise<VoiceResponse>{
 f.requests.push(r);
 if(kakaoFixture&&(r.action==='hands'||r.action==='say')){
  const reply=kakaoReplies.get(r.text!);
  if(!reply)throw Error('Unexpected mock KakaoTalk command');
  if(r.action==='hands')return reply;
  session.notice=reply.handsNotice!;
  return {...reply,session:{...session}};
 }
 if(r.action==='hands'){
  if(f.deferStandbyHands){
    const key=r.text==='핸즈 멈춰'?'releaseHandsStop':'releaseHandsCommand';
    if(f[key])throw Error('Duplicate pending Hands request');
    return new Promise<VoiceResponse>((resolve,reject)=>{
      f[key]=(reply:VoiceResponse|null)=>{
        delete f[key];
        if(reply)resolve(reply);else reject(Error('Mock Hands transport failed'));
      };
    });
  }
  if(r.text==='핸즈 멈춰'){
    f.resolveHands?.();
    if(f.delayStop)await new Promise<void>(resolve=>{f.releaseStop=resolve;});
    return {handsNotice:'핸즈 · 중단했습니다.'};}
  if(f.holdHands)await new Promise<void>(resolve=>{f.resolveHands=resolve;});
  return {handsNotice:f.holdHands?'핸즈 · 중단했습니다.':'핸즈 · 로컬 · 버튼 입력이 확인됐습니다.'};
 }
 if(r.action==='capabilities')return {configured:true,model:'gpt-realtime-2.1',voice:'marin',...(f.bothProviders?{providers:{openai:{configured:true,model:'gpt-realtime-2.1'},gemini:{configured:true,model:'gemini-3.8-live'}}}:{})};
 if(r.action==='prepare'||r.action==='connect'){const gate=startupGate(r.action);if(gate)await gate;}
 if(r.action==='prepare'){receipt=null;session={id:'voice_fixture',state:'prepared',mode:r.mode!,provider:r.provider??'openai',label:r.target?.kind==='ops'?'AgentsToZ OPS':'테스트 프로젝트 · Codex',activeTarget:r.target?.kind==='ops'?{kind:'ops',label:'AgentsToZ OPS'}:r.target?.kind==='workroom'?{kind:'workroom',label:r.target.targetId==='project_other'?'다른 프로젝트':'테스트 프로젝트',targetId:r.target.targetId,sessionId:r.target.sessionId,agent:'codex'}:undefined,draft:null,notice:'준비 중',expiresAt:Date.now()+900000};return {session:{...session}};}
 if(r.action==='connect'){session.state='active';session.notice='음성 연결됨';return {sdp:'v=0',session:{...session}};}
 if(r.action==='state')return {session:{...session}};
 if(r.action==='stop'){if(f.holdStop)await new Promise<void>(resolve=>{f.releaseStop=resolve;});session.state='ended';session.draft=null;session.notice='음성 대화를 종료했습니다. 워크룸 작업은 유지됩니다.';return {session:{...session}};}
 if(r.action==='discard'){session.draft=null;return {session:{...session}};}
 if(r.action==='submit'){if(!receipt){receipt=r.requestId;f.sends++;}else if(receipt!==r.requestId)throw Error('DUPLICATE SUBMIT');if(f.loseReceipt){f.loseReceipt=false;throw Error('전송 영수증 연결 끊김');}session.notice=isPaseoLaunchVoiceDraft(r.draftId??'')?'3호 · 원격 작업 시작을 확인 중입니다.':`${VOICE_SENT_NOTICE}: 「${r.text}」 · 입력 접수이며 작업 완료가 아닙니다.`;session.draft=null;return {session:{...session}};}
 // The voice dock (VOC 2026-09-29). An older Mac rejects these like normalizeVoiceRequest does an unknown action.
 if(['partners','partner','caption','projects','relay'].includes(r.action)&&f.olderMac)throw Error('지원하지 않는 음성 요청입니다.');
 const room={kind:'workroom' as const,label:'테스트 프로젝트',targetId:'project_fixture',sessionId:'terminal_fixture',agent:'codex' as const};
 if(r.action==='partners')return {session:{...session},partners:[{kind:'ops',label:'AgentsToZ OPS'},room]};
 if(r.action==='relay')return {session:{...session}};
 if(r.action==='say'){if(f.olderMac)throw Error('지원하지 않는 음성 요청입니다.');if(f.holdSay)await new Promise<void>(resolve=>{f.releaseSay=resolve;});return {session:{...session}};}
 if(r.action==='projects'&&f.holdProjectQuery&&r.text===f.holdProjectQuery)await new Promise<void>(resolve=>{f.releaseProjectQuery=resolve;});
 if(r.action==='projects'||r.action==='projects.page'){const all=[{id:'project_fixture',label:'테스트 프로젝트'},{id:'project_other',label:'다른 프로젝트'}];const projects=r.text?all.filter(p=>p.label.includes(r.text!)):all;return r.action==='projects.page'?{projectPage:{projects,total:projects.length,nextOffset:null}}:{projects};}
 if(r.action==='partner'){if(session.draft)throw Error('현재 지시 초안을 먼저 보내거나 버린 뒤 대화 상대를 바꾸세요.');const p=r.partner!;session.activeTarget=p.kind==='ops'?{kind:'ops',label:'AgentsToZ OPS'}:p.kind==='project'?{kind:'workroom',label:p.targetId==='project_other'?'다른 프로젝트':'테스트 프로젝트',targetId:p.targetId,sessionId:'terminal_'+p.targetId.slice(8),agent:p.agent??'codex'}:room;return {session:{...session}};}
 if(r.action==='caption'){const ko=/[가-힣]/.test(r.text!);return {caption:{text:r.text!,translation:ko?'(EN) '+r.text:'(KO) '+r.text,source:ko?'ko':'en'}};}
 throw Error('unexpected');
}
f.transcribe=()=>{session.draft={id:'draft_fixture',text:'음성 입력 테스트',label:session.label};};
f.preparePaseo=(automatic=false)=>{
 receipt=null;
 const settings=automatic?'auto / auto':'Sonnet / low';
 session.draft={id:PASEO_LAUNCH_VOICE_DRAFT_PREFIX+crypto.randomUUID(),text:'README 구조를 살펴봐',label:`3호 · Paseo · claude ${settings} · QA`};
};
f.reportPaseoUnconfirmed=()=>{session.notice='3호 · 원격 시작 미확인. 같은 요청의 영수증을 확인하세요.';};
f.reportPaseoStarted=()=>{session.notice='3호 · Paseo · claude auto / auto · QA · 원격 작업 시작 확인 · 실행 설정 claude-sonnet-5-5 / low · 승인 대기';};
const pairedReceipts=new Map<string,{request:VoiceRequest;response:VoiceResponse}>();
async function pairedTransport(request:VoiceRequest,device:string):Promise<VoiceResponse>{
 if(request.action==='state'&&f.pairedOffline)throw new TypeError('Load failed');
 if(request.action!=='say')return transport(request);
 if(f.pairedOffline){f.pairedOfflineClicks=(f.pairedOfflineClicks??0)+1;throw Object.assign(Error('휴대폰이 오프라인입니다.'),{code:'REMOTE_CONTROL_PHONE_OFFLINE'});}
 const id=device+':'+request.requestId,prior=pairedReceipts.get(id);
 (f.pairedWire??=[]).push({device,...request});
 if(prior&&JSON.stringify(prior.request)!==JSON.stringify(request))throw Error('Changed invocation under the original request ID');
 if(!prior){
  const target=request.route==='project_fixture'?'테스트 프로젝트':request.route==='project_other'?'다른 프로젝트':null;
  if(!target||device!=='three')throw Error('The paired invocation must address the selected fixture host and project');
  session.notice=`아젠투지가 ${target}에 보냄: 「${request.text}」 · 입력 접수이며 작업 완료가 아닙니다.`;
  const entry={request,response:{session:{...session}}};
  pairedReceipts.set(id,entry);
  (f.pairedAccepted??=[]).push({device,...request});
 }
 await new Promise<void>(resolve=>setTimeout(resolve,20));
 if(f.pairedDropNext){
  f.pairedDropNext=false;f.pairedOffline=true;
  throw f.pairedRelayError?Object.assign(new Error('릴레이 응답 연결 끊김'),{code:'REMOTE_CONTROL_RESULT_UNREACHABLE'}):new TypeError('Load failed');
 }
 return pairedReceipts.get(id)!.response;
}
function MobileLiveFixture(){
 const [device,setDevice]=React.useState('one');
 const [controllers,setControllers]=React.useState<Record<string,object>>(()=>({one:{},three:{},offline:{}}));
 const receiptRefs=React.useMemo(createVoiceOpsReceiptRefStore,[]);
 const receiptMode=new URLSearchParams(location.search).has('owned-ops-receipt');
 React.useEffect(()=>{
   f.selectDevice=setDevice;
   f.replacePairing=(host:string)=>setControllers(previous=>({...previous,[host]:{}}));
 },[]);
 const controller=controllers[device];
 const devices=[{id:'one',label:'아젠투지 1호',unavailable:false},{id:'three',label:'아젠투지 3호',unavailable:false},{id:'offline',label:'아젠투지 2호 · 연결 끊김',unavailable:true}];
 const bound=React.useCallback(async(r:VoiceRequest)=>{
  (f.deviceRequests??=[]).push({device,action:r.action});
  if(r.action==='capabilities'&&f.holdCapabilities){
   f.holdCapabilities=false;
   await new Promise<void>(resolve=>{f.releaseCapabilities=resolve;});
  }
  return new URLSearchParams(location.search).has('paired-receipts')?pairedTransport(r,device):transport(r);
 },[device]);
 const voice=React.useMemo(()=>receiptMode?remoteVoiceTransport(async incoming=>{
   const request=incoming.workspace.voice!;
   if(request.action==='ops.recover'){
     (f.ownedRecoveries??=[]).push({device,request});
     if(f.holdOwnedRecovery)await new Promise<void>(resolve=>{f.releaseOwnedRecovery=resolve;});
     if(f.ownedRevoked)throw Error('fixture permission changed');
     if(f.ownedRecoveryAmbiguous)throw Error(OPS_VOICE_RECOVERY_AMBIGUOUS);
     return {kind:'workspace',action:'voice',voice:{recoveredOpsRequest:f.recoveredOwned?.device===device
       ?{state:'found',requestId:f.recoveredOwned.requestId}:{state:'empty'}}};
   }
   if(request.action==='ops.receipt'){
     (f.ownedReads??=[]).push({device,request});
     if(f.holdOwnedRead)await new Promise<void>(resolve=>{f.releaseOwnedRead=resolve;});
     const receipt=f.ownedReceipt??f.recoveredOwned;
     if(f.ownedRevoked||receipt?.device!==device||receipt.requestId!==request.originalOpsRequestId)
       throw Error('fixture permission changed');
     return {kind:'workspace',action:'voice',voice:{opsReceipt:{
       requestId:receipt.requestId,state:'completed',result:'원래 지시 작업 완료',evidence:'상대 기기 수행 근거',
     }}};
   }
   if(request.action==='signal.append')return {kind:'workspace',action:'voice',voice:{}};
   if(request.action==='signal.connect'){
     const response=await bound({...request,action:'connect',sdp:'v=0'});
     return {kind:'workspace',action:'voice',voice:{chunk:response.sdp,part:0,parts:1}};
   }
   const response=await bound(request);
   if(request.opsReceiptsV1&&request.action==='capabilities'){
     if(f.holdOwnedProbe)await new Promise<void>(resolve=>{f.releaseOwnedProbe=resolve;});
     (f.ownedProbes??=[]).push({device,state:f.client.snapshot().phase});
     if(new URLSearchParams(location.search).has('legacy-owned-ops'))
       throw Object.assign(Error('legacy request decoder'),{code:AI_TERMINAL_REQUEST_INVALID_CODE});
     response.opsReceiptsV1=true;
     if(request.opsRecoveryV1)response.opsRecoveryV1=true;
   }
   if(request.opsReceiptsV1&&request.action==='state'&&f.ownedReceipt?.device===device)
     response.opsReceiptRef=f.ownedReceipt.requestId;
   return {kind:'workspace',action:'voice',voice:response};
 },'registered_ops',undefined,undefined,undefined,'after-ready',controller?receiptRefs(controller,'registered_ops'):undefined):bound,
 [receiptMode,bound,device,controller,receiptRefs]);
 return <React.Fragment key={new URLSearchParams(location.search).has('keep-live-dock')?'paired-dock':device}>
  <VoiceButton target={{kind:'ops'}} label="AgentsToZ OPS" transport={voice} openOnEvent/>
  <AgentsToZVoiceDock remote deviceName={devices.find(entry=>entry.id===device)!.label} transport={voice}
   mobileLive={{selectedId:device,devices,select:setDevice,showWork:()=>{f.workHost=device;}}}/>
 </React.Fragment>;
}
function Fixture(){
 const [secondary,setSecondary]=React.useState(false);React.useEffect(()=>{f.setSecondaryOps=setSecondary;},[]);
 const remote=new URLSearchParams(location.search).has('remote');
 return <main><h1>음성 기능 검증 · 가상 마이크/제공자</h1><VoiceSentReceipt sessionId="terminal_fixture"/><VoiceButton target={{kind:'ops'}} label="AgentsToZ OPS" transport={transport} remote={remote} openOnEvent/>{location.search.includes('no-ops')?<AgentsToZVoiceDock transport={transport} remote opsMissing workroomFallback={{list:async()=>(f.rooms??[]),transport:()=>transport}}/>:<AgentsToZVoiceDock transport={transport} remote={remote}/>}{secondary&&<VoiceButton target={{kind:'ops'}} label="비활성 OPS" disabled transport={transport}/>}</main>;
}
createRoot(document.getElementById('root')!).render(new URLSearchParams(location.search).has('live')?<MobileLiveFixture/>:<Fixture/>);
