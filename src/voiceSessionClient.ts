import {terminalLocalRequest} from './aiTerminalClient';
import {VOICE_ENDPOINT,normalizeVoiceResponse,type VoiceRequest,type VoiceResponse} from './voiceSessionProtocol';
import type {WorkroomTransport} from './WorkroomSessionFooter';
import type {LiveActivityStage,VoiceFailureArea} from './automaticErrorReport';
import {commonMemoryUuid} from './commonMemoryCrypto';
import {AI_TERMINAL_REQUEST_INVALID_CODE} from './aiTerminalProtocol';
export interface VoiceTransport {
  (request:VoiceRequest):Promise<VoiceResponse>;
  /** This transport's acknowledged request reference, held only while the paired page is alive. */
  ownedOpsReceipt?:{
    snapshot():string|null;
    subscribe(listener:()=>void):()=>void;
    afterReady?():void;
    recover():Promise<string|null>;
  };
}
type VoiceOpsReceiptRef={current:string|null;generation:number};

/** Same paired controller and OPS target can retain one reference across page-internal host switches. */
export function createVoiceOpsReceiptRefStore(){
  const refs=new WeakMap<object,{targetId:string;ref:VoiceOpsReceiptRef}>();
  return (controller:object,targetId:string):VoiceOpsReceiptRef=>{
    const previous=refs.get(controller);
    if(previous?.targetId===targetId)return previous.ref;
    const ref={current:null,generation:0};
    refs.set(controller,{targetId,ref});
    return ref;
  };
}

export const localVoiceTransport:VoiceTransport=async request=>normalizeVoiceResponse(await terminalLocalRequest(VOICE_ENDPOINT,request));
export function remoteVoiceTransport(transport:WorkroomTransport,targetId:string,onFailure?:(area:VoiceFailureArea,error:unknown)=>void,
  receiveHostFailures?:()=>boolean,activity?:{enabled():boolean;report(stage:LiveActivityStage):void},opsReceiptSupport:boolean|'after-ready'=false,
  opsReceiptRef:VoiceOpsReceiptRef={current:null,generation:0}):VoiceTransport {
  const send:VoiceTransport=async voice=>normalizeVoiceResponse((await transport({operation:'workspace',requestId:voice.requestId,targetId,workspace:{action:'voice',voice}})).voice);
  let hostSupportsFailures:boolean|undefined,reportedSession:string|undefined;
  const reportedAreas=new Set<VoiceFailureArea>();
  let hostSupportsActivity:boolean|undefined,activitySession:string|undefined;
  const reportedActivity=new Set<LiveActivityStage>();
  let prepareDiagnosticsSupported:boolean|undefined,opsReceiptsSupported:boolean|undefined;
  let opsRecoverySupported=false;
  const receiptGeneration=++opsReceiptRef.generation;
  const opsReceiptListeners=new Set<()=>void>();
  let receiptProbe:Promise<void>|undefined;
  const publishOpsReceipt=(ref:string)=>{
    if(opsReceiptRef.generation!==receiptGeneration||opsReceiptRef.current===ref)return;
    opsReceiptRef.current=ref;
    for(const listener of opsReceiptListeners)listener();
  };
  const discoverOpsReceipts=()=>{
    if(receiptProbe||opsReceiptsSupported!==undefined)return receiptProbe;
    receiptProbe=send({action:'capabilities',requestId:commonMemoryUuid(),opsReceiptsV1:true,prepareDiagnostics:true})
      .then(reply=>{opsReceiptsSupported=reply.opsReceiptsV1===true;},error=>{
        if((error as {code?:unknown}|null)?.code===AI_TERMINAL_REQUEST_INVALID_CODE)opsReceiptsSupported=false;
      }).finally(()=>{receiptProbe=undefined;});
    return receiptProbe;
  };
  const recoverOpsRequest=async()=>{
    const current=()=>opsReceiptRef.generation===receiptGeneration;
    if(!current())throw Error('연결 기기가 변경되었습니다.');
    if(!opsRecoverySupported){
      const capabilities=await send({action:'capabilities',requestId:commonMemoryUuid(),opsReceiptsV1:true,opsRecoveryV1:true}).catch(error=>{
        if((error as {code?:unknown}|null)?.code===AI_TERMINAL_REQUEST_INVALID_CODE)
          throw Error('연결한 기기에서 이전 음성 요청 확인을 지원하지 않습니다.');
        throw error;
      });
      if(!current())throw Error('연결 기기가 변경되었습니다.');
      if(!capabilities.opsRecoveryV1||!capabilities.opsReceiptsV1)throw Error('이 연결에서 이전 음성 요청을 확인할 수 없습니다.');
      opsRecoverySupported=true;
      opsReceiptsSupported=true;
    }
    const {recoveredOpsRequest}=await send({action:'ops.recover',requestId:commonMemoryUuid()});
    if(!current())throw Error('연결 기기가 변경되었습니다.');
    if(!recoveredOpsRequest)throw Error('이전 음성 요청 확인 응답을 받지 못했습니다.');
    return recoveredOpsRequest.state==='found'?recoveredOpsRequest.requestId:null;
  };
  // Before the first prepare, a caller can read an existing authenticated session.
  let diagnosticsSession:string|null|undefined,diagnosticsGeneration=0;
  const matchesDiagnostics=(sessionId:string|undefined)=>diagnosticsSession===undefined||diagnosticsSession===sessionId;
  const invalidateDiagnostics=()=>{diagnosticsSession=null;++diagnosticsGeneration;};
  const terminal=(session:VoiceResponse['session'])=>session?.state==='ended'||session?.state==='failed';
  const includeFailures=()=>!!onFailure&&hostSupportsFailures!==false&&receiveHostFailures?.()===true;
  const includeActivity=()=>hostSupportsActivity!==false&&activity?.enabled()===true;
  const reportActivity=(sessionId:string,stage:LiveActivityStage)=>{
    if(activity?.enabled()!==true)return;
    if(activitySession!==sessionId){activitySession=sessionId;reportedActivity.clear();}
    if(reportedActivity.has(stage))return;
    reportedActivity.add(stage);
    try{activity.report(stage);}catch{/* Keep normal voice requests independent. */}
  };
  const reportFailures=(voice:VoiceRequest,response:VoiceResponse)=>{
    hostSupportsFailures=response.failureAreas!==undefined;
    if(response.session?.id===voice.sessionId&&receiveHostFailures?.()===true){
      if(reportedSession!==voice.sessionId){reportedAreas.clear();reportedSession=voice.sessionId;}
      for(const area of response.failureAreas??[]){
        if(receiveHostFailures?.()!==true)break;
        if(reportedAreas.has(area))continue;
        reportedAreas.add(area);
        try{onFailure?.(area,new Error('Remote voice operation failed'));}catch{/* Keep normal state polling independent. */}
      }
    }
  };
  const failureState=async(voice:VoiceRequest,current:()=>boolean)=>{
    if(!includeFailures())return send(voice);
    let response:VoiceResponse;
    try{
      response=await send({...voice,requestId:commonMemoryUuid(),includeFailureAreas:true});
    }catch(error){
      if(!current()||hostSupportsFailures===true)throw error;
      hostSupportsFailures=false;
      return send(voice);
    }
    if(current())reportFailures(voice,response);
    return response;
  };
  const state=async(voice:VoiceRequest,current:()=>boolean)=>{
    if(!includeActivity())return failureState(voice,current);
    const includeFailureAreas=includeFailures();
    let response:VoiceResponse;
    try{
      response=await send({...voice,requestId:commonMemoryUuid(),includeActivity:true,...(includeFailureAreas?{includeFailureAreas:true}:{})});
    }catch(error){
      if(!current()||hostSupportsActivity===true)throw error;
      hostSupportsActivity=false;
      return failureState(voice,current);
    }
    if(!current())return response;
    hostSupportsActivity=response.activity!==undefined;
    if(includeFailureAreas)reportFailures(voice,response);
    if(voice.sessionId&&response.session?.id===voice.sessionId)
      for(const stage of response.activity??[])reportActivity(voice.sessionId,stage);
    return response;
  };
  const request:VoiceTransport=async voice=>{
    if(voice.action!=='connect')return send(voice);
    const sdp=voice.sdp!,parts=Math.ceil(sdp.length/4000);
    for(let part=0;part<parts;part++)await send({action:'signal.append',requestId:voice.requestId+'_'+part,sessionId:voice.sessionId,part,parts,chunk:sdp.slice(part*4000,(part+1)*4000)});
    const first=await send({action:'signal.connect',requestId:voice.requestId,sessionId:voice.sessionId});
    let answer=first.chunk??'';if(!first.parts)throw new Error('음성 연결 응답을 확인하지 못했습니다.');
    for(let part=1;part<first.parts;part++){
      const next=await send({action:'signal.read',requestId:voice.requestId+'_read_'+part,sessionId:voice.sessionId,part});
      if(next.part!==part||next.parts!==first.parts)throw new Error('음성 연결 조각이 변경되었습니다.');
      answer+=next.chunk;
    }
    return normalizeVoiceResponse({sdp:answer});
  };
  const voiceTransport:VoiceTransport=async voice=>{
    if(voice.action==='prepare'||(voice.action==='stop'&&matchesDiagnostics(voice.sessionId)))invalidateDiagnostics();
    const generation=diagnosticsGeneration;
    const current=()=>generation===diagnosticsGeneration&&(voice.action==='prepare'||matchesDiagnostics(voice.sessionId));
    try{
      const probeDiagnostics=prepareDiagnosticsSupported===undefined&&(includeFailures()||includeActivity());
      if(voice.action==='capabilities'&&opsReceiptSupport===true&&opsReceiptsSupported===undefined){
        try{
          const capabilities=await send({...voice,opsReceiptsV1:true,...(probeDiagnostics?{prepareDiagnostics:true}:{})});
          opsReceiptsSupported=capabilities.opsReceiptsV1===true;
          if(probeDiagnostics)prepareDiagnosticsSupported=capabilities.prepareDiagnostics===true;
          return capabilities;
        }catch(error){
          if((error as {code?:unknown}|null)?.code!==AI_TERMINAL_REQUEST_INVALID_CODE)throw error;
          opsReceiptsSupported=false;
        }
      }
      if(voice.action==='capabilities'&&probeDiagnostics){
        // Only the read-only capability request is retried after a legacy decoder refuses the field.
        try{
          const capabilities=await send({...voice,prepareDiagnostics:true});
          prepareDiagnosticsSupported=capabilities.prepareDiagnostics===true;
          return capabilities;
        }catch(error){
          if((error as {code?:unknown}|null)?.code!==AI_TERMINAL_REQUEST_INVALID_CODE)throw error;
          prepareDiagnosticsSupported=false;
          return await send(voice);
        }
      }
      if(voice.action==='prepare'){
        const bundled=prepareDiagnosticsSupported===true;
        const prepared=await send({...voice,...(bundled&&includeFailures()?{includeFailureAreas:true}:{}),
          ...(bundled&&includeActivity()?{includeActivity:true}:{})});
        if(current()&&prepared.session&&!terminal(prepared.session)){
          const sessionId=prepared.session.id;
          diagnosticsSession=sessionId;
          reportActivity(sessionId,'call-opened');
          // Older hosts opt in through state. Updated hosts collect from the acknowledged prepare onward.
          if(!bundled&&(includeFailures()||includeActivity())){
            try{await state({action:'state',requestId:commonMemoryUuid(),sessionId},current);}
            catch{/* Diagnostics must never reject an admitted voice session. */}
          }
        }
        return prepared;
      }
      if(voice.action==='state'&&current()){
        const response=await state(opsReceiptsSupported===true?{...voice,opsReceiptsV1:true}:voice,current);
        if(current()&&opsReceiptsSupported===true&&response.session?.id===voice.sessionId&&response.opsReceiptRef)
          publishOpsReceipt(response.opsReceiptRef);
        if(current()&&diagnosticsSession===voice.sessionId&&response.session?.id===voice.sessionId&&terminal(response.session))invalidateDiagnostics();
        return response;
      }
      if(voice.action==='ops.receipt'){
        if(opsReceiptSupport==='after-ready'&&voice.originalOpsRequestId===opsReceiptRef.current)
          await discoverOpsReceipts();
        if(opsReceiptsSupported!==true)throw Error('연결한 기기에서 원래 음성 요청 확인을 지원하지 않습니다.');
        const response=await send(voice);
        if(!response.opsReceipt||response.opsReceipt.requestId!==voice.originalOpsRequestId?.toLowerCase())
          throw Error('상대 기기의 응답이 원래 요청과 다릅니다.');
        return response;
      }
      return await request(voice);
    }
    catch(error){
      const area=voice.action==='prepare'||voice.action==='connect'||voice.action==='media.connect'?'voice-connection'
        :voice.action==='say'||voice.action==='submit'||voice.action==='partner'?'voice-delivery':null;
      if(area&&current()&&!(error instanceof Error&&error.name==='AbortError')){
        try{onFailure?.(area,error);}catch{/* The original voice error is still returned to the dock. */}
      }
      throw error;
    }
  };
  if(opsReceiptSupport)voiceTransport.ownedOpsReceipt={
    snapshot:()=>opsReceiptRef.current,
    subscribe(listener){opsReceiptListeners.add(listener);return()=>{opsReceiptListeners.delete(listener);};},
    recover:recoverOpsRequest,
    // Workroom discovery never gates opening or readiness, and joins the background queue.
    ...(opsReceiptSupport==='after-ready'?{afterReady:discoverOpsReceipts}:{}),
  };
  return voiceTransport;
}
