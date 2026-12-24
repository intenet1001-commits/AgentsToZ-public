import {OPS_EXTERNAL_QUESTION_ACCESS,OPS_REQUEST_VERSION,OPS_REQUEST_LEGACY_UNSUPPORTED_MESSAGE,OPS_REQUEST_NOT_FOUND_MESSAGE,OPS_REQUEST_UNSUPPORTED_MESSAGE,COMMUNITY_CONTROL_EXECUTE_TIMEOUT_MESSAGE,
  COMMUNITY_CONTROL_RESPONSE_TOO_LARGE_MESSAGE,normalizeOpsReceipt,opsRequestId,normalizeOpsThreadLinks,OpsRequestError,type OpsRequestReceipt} from './opsRequestProtocol';
import {AgentDialogueHostError} from './agentDialogueHost';
import {opsRequestMcpBody} from './opsRequestMcp';
import {askCommunityOps,opsFanoutText,planOpsFanout,waitCommunityOps,type OpsFanoutDependencies,type OpsFanoutPlan} from './opsRequestFanout';
import {withOpsAttention} from './opsAttention';
import type {OpsRequestHost} from './opsRequestHost';
import {TesterShardError} from './testerShardProtocol';
import {unavailableOpsReceiverPlatform,type CommunityDevicePlatform} from './communityDevicePlatform';
import {windowsOpsPeerWhy,windowsOpsReceiveSteps,type WindowsOpsPeerReason} from './windowsOpsReceiver';
import type {createTesterShardSender} from './testerShardFanout';
import type {OpsSentLedgerPort,PhoneRoomRequestOwner} from './opsSentLedger';
import type {OpsSentFailure} from './opsSentLedgerModel';
export interface OpsRequestDispatchDependencies {
  devices():Promise<{inside:boolean;devices:{endpointId:string;deviceId:string;displayName:string;kind:'ops'|'project';lastSeenAt?:string|null;
    platform?:CommunityDevicePlatform|null;opsReceiveReady?:true;opsReceiveBlocked?:WindowsOpsPeerReason}[]}>;
  call(endpointId:string,request:Record<string,unknown>,timeoutMs:number,expectedTargetDeviceId?:string):Promise<Record<string,unknown>>;
  /** Windows without the authenticated native transport cannot reach a known Mac over the legacy mailbox. */
  windowsNativeTransportMissing?:boolean;
  /** Why, in one sentence, when this Windows install knows (src/windowsOpsReceiver.ts `windowsOpsSelfWhy`); wording only. */
  windowsNativeTransportWhy?:()=>string|null;
  /** `startThread` is bound to the calling Workroom session by `callerOpsRequestDispatch`: only a task's worker opens its threads. */
  host:Pick<OpsRequestHost,'complete'>&Partial<Pick<OpsRequestHost,'startThread'|'readReceivedReceipt'>>;
  /** Remote tester shards (src/testerShardFanout.ts); a host without them answers the two tools as unsupported. */
  testerShards?:ReturnType<typeof createTesterShardSender>;
  /**
   * This Mac's record of what it sent (src/opsSentLedger.ts). A submit or ask is written before it is sent and is not
   * sent when that write fails; what comes back is recorded afterwards, and a failure to record that never hides it.
   */
  ledger?:OpsSentLedgerPort;
  now?:()=>number;sleep?:(ms:number)=>Promise<void>;
  /** Requests this dispatch writes were sent by an AI through the OPS MCP tools (src/opsRequestHost.ts `callerOpsRequestDispatch`). */
  sentBy?:'ai';
}
/**
 * Every status read of a wait gets at least this budget. A community round trip takes ~0.4 s while the receiver is
 * active and ~1.6 s (p90 ~2.8 s) while it idles, so a 1 s budget ended nearly every wait on a timeout that reads
 * "unknown whether it ran". The wait stops early instead of starting a read it cannot finish before its deadline.
 */
export const OPS_WAIT_CALL_FLOOR_MS=5000;
/**
 * The receiver's answer carries only a message; keep the reason and recover the codes callers act on. Any other
 * answer stays the neutral OPS_REQUEST_FAILED: its text alone does not prove the task was never admitted, so a code
 * that reads "refused" would invite a resubmit under a new ID, and the work would run twice.
 */
function receiverRefusal(error:unknown):OpsRequestError{
  const message=typeof error==='string'&&error.trim()?error:'상대 OPS가 작업 요청을 처리하지 못했습니다.';
  if(message===OPS_REQUEST_LEGACY_UNSUPPORTED_MESSAGE)
    return new OpsRequestError('OPS_HOST_OUTDATED','상대 기기의 AgentsToZ를 업데이트하세요. 지금 버전은 OPS 작업 요청을 받지 못합니다.');
  if(message===OPS_REQUEST_NOT_FOUND_MESSAGE)return new OpsRequestError('OPS_REQUEST_NOT_FOUND',message);
  // The receiver may still admit or have run it: check the same ID, never resend under a new one.
  if(message===COMMUNITY_CONTROL_EXECUTE_TIMEOUT_MESSAGE||message===COMMUNITY_CONTROL_RESPONSE_TOO_LARGE_MESSAGE)
    return new OpsRequestError('OPS_REQUEST_OUTCOME_UNKNOWN',message);
  return new OpsRequestError('OPS_REQUEST_FAILED',message);
}
const CALLER_ENDED='호출 권한이 종료되었습니다.';
/**
 * A read-only question (`mode:'question'`, 2026-12-11) reached a receiver that does not run the restricted question worker.
 * Every receiver since the first `ops-request-v1` refuses an unknown key, so it ran nothing and no full worker opened.
 * Never resent without the access: the sender marked it read-only, and only the receiver can enforce that.
 */
export const OPS_QUESTION_RECEIVER_OUTDATED='상대 기기의 AgentsToZ를 업데이트하세요. 이전 버전은 읽기 전용 질문을 받지 못해 아무것도 실행하지 않았습니다. 일반 작업으로 바꿔 보내지 마세요.';
const SENDER_NOT_ENROLLED='OPS_REQUEST_SENDER_NOT_ENROLLED';
/** The Windows sender's refusal, with this install's own reason when it knows one (2026-12-06). The code never changes. */
export function windowsSenderNotEnrolledText(why:string|null):string{
  return '이 Windows 기기의 인증된 커뮤니티 연결이 아직 준비되지 않았습니다.'+(why?` ${why}`:'');
}
/**
 * Whether a failed OPS call reached the other device, from the caller's side.
 * - `not-sent`: refused before anything left this Mac (input, permission, target, the community gates). Fix it and resend
 *   the same requestId.
 * - `answered`: the receiving OPS answered with a refusal (OPS_REQUEST_FAILED keeps that single meaning).
 * - `unknown`: it may have run. Look it up with the same requestId; never resend under a new one.
 */
export type OpsRequestFailureOutcome='not-sent'|'answered'|'unknown';
const OPS_NOT_SENT=new Set(['OPS_REQUEST_PERMISSION','OPS_REQUEST_TARGET','OPS_REQUEST_INVALID','OPS_REQUEST_FORWARD_DENIED','OPS_REQUEST_CALLER_ENDED',
  'OPS_REQUEST_RECEIVER_NOT_MAC',SENDER_NOT_ENROLLED,'OPS_REQUEST_LEDGER','OPS_REQUEST_LEDGER_FULL']);
const LEDGER_FAILED='보낸 기록을 남기지 못해 보내지 않았습니다. 잠시 뒤 같은 요청으로 다시 보내세요.';
/** Windows must be present in the authenticated transport's authorized directory. */
export function opsReceiverNotMac(device:{displayName:string;platform?:CommunityDevicePlatform|null;opsReceiveReady?:true;opsReceiveBlocked?:WindowsOpsPeerReason}|undefined):OpsRequestError|null{
  const os=unavailableOpsReceiverPlatform(device?.platform,device?.opsReceiveReady);
  if(os&&device?.platform==='win32'){
    const reason=device.opsReceiveBlocked;
    if(!reason)return new OpsRequestError('OPS_REQUEST_RECEIVER_NOT_MAC',`‘${device.displayName}’ 기기는 Windows PC라 인증된 OPS 수신 연결을 먼저 준비해야 합니다.`);
    const steps=reason==='not-approved'?` ${windowsOpsReceiveSteps('peer').slice(1).join(' ')}`:'';
    return new OpsRequestError('OPS_REQUEST_RECEIVER_NOT_MAC',`‘${device.displayName}’ 기기의 OPS 수신을 확인하지 못했습니다. ${windowsOpsPeerWhy(reason)}${steps}`);
  }
  return os?new OpsRequestError('OPS_REQUEST_RECEIVER_NOT_MAC',`‘${device!.displayName}’ 기기는 ${os}라 아직 OPS 작업 요청을 받을 수 없습니다. Mac 기기를 고르세요.`):null;
}
const OPS_ANSWERED=new Set(['OPS_REQUEST_FAILED','OPS_REQUEST_NOT_FOUND','OPS_HOST_OUTDATED']);
/** Thrown by controlCall before control-send (no endpoint, left the community, the source changed). */
const DIALOGUE_NOT_SENT=new Set(['AGENT_DIALOGUE_CONTROL_TARGET_INVALID','AGENT_DIALOGUE_CONTROL_NOT_IN_COMMUNITY','AGENT_DIALOGUE_CONTROL_SOURCE_CHANGED']);
export function opsRequestFailureOutcome(error:unknown):OpsRequestFailureOutcome{
  if(error instanceof OpsRequestError)return OPS_NOT_SENT.has(error.code)?'not-sent':OPS_ANSWERED.has(error.code)?'answered':'unknown';
  if(error instanceof AgentDialogueHostError)return error.delivery??(DIALOGUE_NOT_SENT.has(error.code)?'not-sent':'unknown');
  return 'unknown';
}
/** The code a caller acts on: an OPS or dialogue code is kept; anything else is unconfirmed, never "the receiver answered". */
export function opsRequestFailureCode(error:unknown):string{
  return error instanceof OpsRequestError||error instanceof AgentDialogueHostError?error.code:'OPS_REQUEST_UNCONFIRMED';
}
const REMOTE_OPERATIONS=new Set(['submit','status','wait','ask','ask-wait','threads']);
/** One sentence on what to do next, appended to the error for an AI or a person reading the MCP answer. */
export function opsRequestOutcomeSentence(operation:unknown,outcome:OpsRequestFailureOutcome,message:string):string{
  if(outcome==='answered')return '';
  const read=operation!=='submit'&&operation!=='ask';
  if(outcome==='not-sent')return read?' 상태 확인을 상대 기기로 보내지 못했습니다. 고친 뒤 같은 요청 ID로 다시 확인하세요.'
    :' 상대 기기로 보내지 않았습니다. 고친 뒤 같은 요청 ID로 다시 보내도 됩니다.';
  const known=message.includes('알 수 없습니다');
  return read?(known?'':' 상태를 확인하지 못했습니다.')+' 새 요청 ID로 보내지 말고 같은 ID로 다시 확인하세요.'
    :(known?'':' 상대 기기에서 실행됐는지는 알 수 없습니다.')+' 새 요청 ID로 보내지 말고 같은 ID로 결과를 확인하세요.';
}
/** Only the transport's own deadline: the read may still be answered later, and it executes nothing. */
const transportTimedOut=(error:unknown)=>(error as {code?:unknown})?.code==='AGENT_DIALOGUE_CONTROL_TIMEOUT';
type OpsRequestActivity = () => boolean | Promise<boolean>;
type OpsDeviceBinding={operation:'submit'|'wait';deviceId:string;access?:typeof OPS_EXTERNAL_QUESTION_ACCESS}
  |{operation:'ask';deviceId?:never;access?:never};
const targetUnavailable=()=>new OpsRequestError('OPS_REQUEST_TARGET','기기 목록에서 현재 참여한 상대 기기를 다시 선택하세요.');
const voiceRequestMissing=()=>new OpsRequestError('OPS_REQUEST_NOT_FOUND','현재 음성 권한으로 보낸 원래 OPS 요청을 확인하세요.');
export function createOpsRequestDispatch(deps:OpsRequestDispatchDependencies){
  /** One device: submit, one status read, or a bounded wait of the same ID. The fan-out calls exactly this per device. */
  const remote=async(operation:'submit'|'status'|'wait',r:Record<string,unknown>,active:OpsRequestActivity,expectedTargetDeviceId?:string,access?:typeof OPS_EXTERNAL_QUESTION_ACCESS):Promise<OpsRequestReceipt>=>{
    const now=deps.now??Date.now,until=now()+Number(r.timeoutMs??0);
    let first=true,last:OpsRequestReceipt|null=null;
    for(;;){
      // Before this read starts nothing more is sent; a later end of the caller cannot know what the last read did.
      if(!(await active()))throw new OpsRequestError(first?'OPS_REQUEST_CALLER_ENDED':'OPS_REQUEST_OUTCOME_UNKNOWN',CALLER_ENDED);
      let reply:Record<string,unknown>;
      try{
        reply=await deps.call(String(r.endpointId),{kind:'ops-request',operation:operation==='submit'?'submit':'status',requestId:r.requestId,
          ...(operation==='submit'?{text:r.text,...(access?{access}:{})}:{})},operation==='wait'?Math.max(OPS_WAIT_CALL_FLOOR_MS,Math.min(8000,until-now())):20_000,expectedTargetDeviceId);
      }catch(error){
        // A status read executes nothing. Once one answered, a later read that timed out leaves that answer current.
        // Any other failure (the peer left, a full inbox, a bad receipt) is reported now, not hidden behind it.
        if(operation==='wait'&&last&&transportTimedOut(error)){
          if(!(await active()))throw new OpsRequestError('OPS_REQUEST_OUTCOME_UNKNOWN',CALLER_ENDED);
          return last;
        }
        throw error;
      }
      if(reply.ok!==true){
        // A receiver that predates `access` refuses the whole request on its exact-key check: nothing ran there.
        if(operation==='submit'&&access&&reply.error===OPS_REQUEST_UNSUPPORTED_MESSAGE)
          throw new OpsRequestError('OPS_HOST_OUTDATED',OPS_QUESTION_RECEIVER_OUTDATED);
        throw receiverRefusal(reply.error);
      }
      const receipt=normalizeOpsReceipt((reply.body as any)?.receipt);
      if(receipt.requestId!==r.requestId)throw new OpsRequestError('OPS_REQUEST_OUTCOME_UNKNOWN','OPS 작업 응답의 요청 ID가 다릅니다.');
      if(!(await active()))throw new OpsRequestError('OPS_REQUEST_OUTCOME_UNKNOWN',CALLER_ENDED);
      last=receipt;
      // Never start a read that could not finish before the deadline; the current receipt is the answer then.
      if(operation!=='wait'||!['queued','starting','running'].includes(receipt.state)||until-now()<OPS_WAIT_CALL_FLOOR_MS)return receipt;
      // Waiting never holds the receiving inbox. It is another bounded status read of the same ID.
      await (deps.sleep??(ms=>new Promise(resolve=>setTimeout(resolve,ms))))(Math.min(first?1000:2000,until-now()-OPS_WAIT_CALL_FLOOR_MS));first=false;
    }
  };
  const dispatch=async(value:unknown,active:OpsRequestActivity=()=>true,voiceScope?:string,phoneRoom?:PhoneRoomRequestOwner,binding?:OpsDeviceBinding):Promise<Record<string,unknown>>=>{
    const body=value as Record<string,unknown>|null;
    const name=({devices:'agentstoz_use_list_ops_devices',submit:'agentstoz_use_submit_ops_request',status:'agentstoz_use_get_ops_request_result',
      'received-status':'agentstoz_use_get_ops_request_result',wait:'agentstoz_use_wait_ops_request',complete:'agentstoz_use_complete_ops_request',
      ask:'agentstoz_use_ask_community_ops','ask-wait':'agentstoz_use_wait_community_ops',
      'tester-run':'agentstoz_use_run_tester_shards','tester-wait':'agentstoz_use_wait_tester_shards',
      thread:'agentstoz_use_start_ops_thread',threads:'agentstoz_use_get_ops_request_threads'} as Record<string,string>)[String(body?.operation)];
    if(!name||!body)throw new OpsRequestError('OPS_REQUEST_INVALID','지원하지 않는 OPS 작업 동작입니다.');
    const {operation,...args}=body;let r:Record<string,unknown>;
    if(binding&&binding.operation!==operation)throw new OpsRequestError('OPS_REQUEST_INVALID','요청의 기기 결속을 확인하세요.');
    const now=deps.now??Date.now,ledger=deps.ledger;
    if(voiceScope!==undefined&&(!/^[a-f0-9]{64}$/.test(voiceScope)||!deps.ledger?.voiceRequestRoute
      ||operation!=='submit'&&operation!=='status'))throw new OpsRequestError('OPS_REQUEST_INVALID','음성 요청의 원래 영수증을 확인하세요.');
    // Only the scoped voice reader may omit the endpoint. Resolve the original row before any delivery.
    let scopedRoute:{endpointId:string;deviceId:string}|null=null;
    if(voiceScope&&operation==='status'){
      if(!(await active()))throw new OpsRequestError('OPS_REQUEST_CALLER_ENDED',CALLER_ENDED);
      scopedRoute=await deps.ledger!.voiceRequestRoute!(opsRequestId(args.requestId),voiceScope,now());
      if(!scopedRoute)throw voiceRequestMissing();
      if(args.endpointId===undefined)args.endpointId=scopedRoute.endpointId;
    }
    try{r=opsRequestMcpBody(name,args);}catch(error){throw error instanceof OpsRequestError?error:new OpsRequestError('OPS_REQUEST_INVALID',error instanceof Error?error.message:'OPS 작업 도구 입력을 확인하세요.');}
    if(!(await active()))throw new OpsRequestError('OPS_REQUEST_CALLER_ENDED',CALLER_ENDED);
    const response=(result:Record<string,unknown>)=>({version:OPS_REQUEST_VERSION,...result});
    if(operation==='received-status'){
      if(r.operation!==operation||!deps.host.readReceivedReceipt)
        throw new OpsRequestError('OPS_REQUEST_INVALID','이 기기의 받은 OPS 작업 조회를 확인하세요.');
      const receipt=await deps.host.readReceivedReceipt(String(r.requestId),String(r.receivedFromDeviceId));
      if(!(await active()))throw new OpsRequestError('OPS_REQUEST_CALLER_ENDED',CALLER_ENDED);
      return response({receipt});
    }
    if(operation==='status'&&r.operation!==operation)
      throw new OpsRequestError('OPS_REQUEST_INVALID','이 기기의 받은 OPS 작업 조회를 확인하세요.');
    if(operation==='tester-run'||operation==='tester-wait'){
      if(!deps.testerShards)throw new OpsRequestError('OPS_REQUEST_INVALID','이 Mac의 AgentsToZ는 테스트 분할 실행을 지원하지 않습니다.');
      try{
        const {operation:_,...input}=r;
        return operation==='tester-run'?await deps.testerShards.run(input as any):await deps.testerShards.wait(input as any);
      }catch(error){
        // Each device's failure is inside the result; what reaches here was refused before anything was sent.
        if(error instanceof TesterShardError)throw new OpsRequestError(error.code,error.message);
        throw error;
      }
    }
    if(operation==='complete')return response({receipt:await deps.host.complete({requestId:r.requestId,capability:r.capability,state:r.state,result:r.result,evidence:r.evidence})});
    // Local: this Mac's worker opens a 업무 스레드 for the device that sent its task. Nothing is sent to another device.
    if(operation==='thread'){
      if(!deps.host.startThread)throw new OpsRequestError('OPS_REQUEST_INVALID','이 Mac의 AgentsToZ는 OPS 작업을 업무 스레드로 넘기지 못합니다.');
      const {version:_,...opened}=await deps.host.startThread({requestId:r.requestId,portId:r.portId,text:r.text,agent:r.agent});return response(opened);}
    const devices=await deps.devices();
    if(!devices.inside)throw new OpsRequestError('OPS_REQUEST_PERMISSION','「커뮤니티 입장·승인」에서 커뮤니티에 입장하세요.');
    if(operation==='devices')return response({devices:devices.devices});
    const verifyRoute=(platform:CommunityDevicePlatform|null|undefined)=>{
      if(deps.windowsNativeTransportMissing&&platform==='darwin')
        throw new OpsRequestError(SENDER_NOT_ENROLLED,windowsSenderNotEnrolledText(deps.windowsNativeTransportWhy?.()??null));
    };
    // Written before sending: if the record cannot be kept, nothing leaves this Mac.
    const ahead=async<T>(write:()=>Promise<T>):Promise<T>=>{
      try{return await write();}catch(error){throw error instanceof OpsRequestError?error:new OpsRequestError('OPS_REQUEST_LEDGER',LEDGER_FAILED);}
    };
    // What came back is recorded best effort: the call already happened, and its answer returns unchanged either way.
    const note=async(write:()=>Promise<void>)=>{try{await write();}catch{/* The caller still gets the answer. */}};
    const failureOf=(error:unknown):OpsSentFailure=>({code:opsRequestFailureCode(error),outcome:opsRequestFailureOutcome(error),
      message:Array.from(error instanceof Error?error.message:'OPS 작업 요청을 처리하지 못했습니다.').slice(0,1200).join(''),at:now()});
    if(operation==='ask'||operation==='ask-wait'){
      const verifyRecipient=(endpointId:string,deviceId:string)=>{
        const device=devices.devices.find(row=>row.endpointId===endpointId&&row.deviceId===deviceId&&row.kind==='ops');
        if(!device)throw new OpsRequestError('OPS_REQUEST_TARGET','처음 보낸 기기의 OPS 연결을 확인하지 못했습니다.');
        const unavailable=opsReceiverNotMac(device);if(unavailable)throw unavailable;
        verifyRoute(device.platform);
      };
      // mode=question: each receiver runs its restricted read-only question worker or refuses (src/opsRequestHost.ts). A
      // re-ask of a question fan-out keeps that access from the ledger, whatever the re-ask said (the Rooms buttons send none).
      let askAccess:typeof OPS_EXTERNAL_QUESTION_ACCESS|undefined=operation==='ask'&&r.mode==='question'?OPS_EXTERNAL_QUESTION_ACCESS:undefined;
      const fanout:OpsFanoutDependencies={
        submit:async(endpointId,requestId,text,deviceId)=>{
          verifyRecipient(endpointId,deviceId);
          return remote('submit',{endpointId,requestId,text},active,deviceId,askAccess);
        },
        wait:async(endpointId,requestId,timeoutMs,deviceId)=>{
          verifyRecipient(endpointId,deviceId);
          return remote('wait',{endpointId,requestId,timeoutMs},active,deviceId);
        },
        // Each device keeps its own code, outcome and next step; one failure never fails the others.
        failure:(kind,error)=>{const outcome=opsRequestFailureOutcome(error),message=error instanceof Error?error.message:'OPS 작업 요청을 처리하지 못했습니다.';
          return {code:opsRequestFailureCode(error),outcome,error:message+opsRequestOutcomeSentence(kind,outcome,message)};},
      };
      const fanoutId=String(r.fanoutId);
      if(operation==='ask-wait'){
        const originalRecipients=await ledger?.fanoutRecipients?.(fanoutId,now());
        const result=await waitCommunityOps(fanout,{fanoutId,endpointIds:r.endpointIds as string[],
          timeoutMs:Number(r.timeoutMs),devices:devices.devices,originalRecipients});
        // Reads only: a failed read is that device's check, never its submit outcome (src/opsSentLedger.ts).
        if(ledger)await note(()=>ledger.recordFanout(fanoutId,{devices:result.devices,read:true},now()));
        return response(result);
      }
      const named=r.endpointIds as string[]|undefined,question=String(r.question);
      const scheduledRetry=binding?.operation==='ask'?true:undefined;
      if(scheduledRetry&&(!ledger||!named?.length||!(await active())))throw new OpsRequestError('OPS_REQUEST_TARGET','원래 정기 업무보고를 확인할 수 없어 다시 보내지 않았습니다.');
      const choose=()=>planOpsFanout({endpointIds:named,devices:devices.devices},now());
      const saved=ledger?await ahead(()=>
        ledger.beginFanout({fanoutId,question,endpointIds:named,plan:choose,phoneScope:phoneRoom?.scope,scheduledRetry,...(askAccess?{access:askAccess}:{})},now())):undefined;
      if(scheduledRetry&&!saved)throw new OpsRequestError('OPS_REQUEST_TARGET','원래 정기 업무보고를 확인할 수 없어 다시 보내지 않았습니다.');
      let admitted:OpsFanoutPlan|undefined;
      if(saved){const {access:kept,...plan}=saved;admitted=plan;if(kept)askAccess=kept;}
      const original=admitted??choose();
      const plan=named?{recipients:original.recipients.filter(device=>named.includes(device.endpointId)),
        skipped:original.skipped.filter(device=>named.includes(device.endpointId))}:original;
      let result:Awaited<ReturnType<typeof askCommunityOps>>;
      try{result=await askCommunityOps(fanout,{fanoutId,question,plan});}
      catch(error){if(ledger)await note(()=>ledger.recordFanout(fanoutId,{failure:failureOf(error)},now()));throw error;}
      if(ledger)await note(()=>ledger.recordFanout(fanoutId,{devices:result.devices,skipped:result.skipped,asked:true,scheduledRetry},now()));
      return response(result);
    }
    // Match the original device even if the endpoint rotates. Native delivery checks the binding again when it sends.
    const requestId=String(r.requestId);
    let target=devices.devices.find(d=>d.endpointId===r.endpointId);
    const original=binding?.operation==='wait'?{endpointId:r.endpointId,deviceId:binding.deviceId}:
      scopedRoute??(operation!=='submit'?await ledger?.requestRecipient?.(requestId,now()):undefined);
    if(original){
      const candidates=devices.devices.filter(d=>d.kind==='ops'&&d.deviceId===original.deviceId);
      if(binding?.operation==='wait'&&candidates.length!==1)throw targetUnavailable();
      const scoped=!!scopedRoute||binding?.operation==='wait';
      target=target?.deviceId===original.deviceId&&(!scoped||target.kind==='ops')?target:undefined;
      if(original.endpointId!==r.endpointId&&!target)throw scopedRoute?voiceRequestMissing():targetUnavailable();
      target??=candidates.length===1?candidates[0]:undefined;
      if(target)r={...r,endpointId:target.endpointId};
    }
    if(!target||binding?.operation==='submit'&&target.deviceId!==binding.deviceId)throw targetUnavailable();
    const notMac=opsReceiverNotMac(target);if(notMac)throw notMac;
    verifyRoute(target.platform);
    if(!(await active()))throw new OpsRequestError('OPS_REQUEST_CALLER_ENDED',CALLER_ENDED);
    const {deviceId}=target;
    if(operation==='threads'){
      // A read of the same ID: it executes nothing, and a receiver that predates threads simply has none to show.
      const reply=await deps.call(target.endpointId,{kind:'ops-request',operation:'threads',requestId},20_000,deviceId);
      if(!(await active()))throw new OpsRequestError('OPS_REQUEST_CALLER_ENDED',CALLER_ENDED);
      if(reply.ok!==true){
        if(reply.error===OPS_REQUEST_UNSUPPORTED_MESSAGE||reply.error===OPS_REQUEST_LEGACY_UNSUPPORTED_MESSAGE)return response({requestId,threads:[],supported:false});
        throw receiverRefusal(reply.error);
      }
      const answer=(reply.body??{}) as {requestId?:unknown;threads?:unknown};
      if(answer.requestId!==requestId)throw new OpsRequestError('OPS_REQUEST_OUTCOME_UNKNOWN','OPS 작업 응답의 요청 ID가 다릅니다.');
      return response({requestId,threads:normalizeOpsThreadLinks(answer.threads),supported:true});
    }
    // mode=question (2026-12-11): the receiver's restricted question worker, framed as the external question path frames
    // it (the fixed question header the receiver requires with `access`). A host binding keeps its own access as before.
    let access=binding?.access;
    if(operation==='submit'&&r.mode==='question'){
      if(binding)throw new OpsRequestError('OPS_REQUEST_INVALID','요청의 기기 결속을 확인하세요.');
      access=OPS_EXTERNAL_QUESTION_ACCESS;r={...r,text:opsFanoutText(r.text)};
    }
    // The ledger keeps a question's access with its row, and every later send of that ID carries it: the follow-up timer
    // and 「같은 요청 다시 보내기」 resend the saved (header) text with no mode, and a receiver that never admitted the first
    // attempt would otherwise run the question as an ordinary task with a full worker.
    if(operation==='submit'&&ledger){
      const saved=await ahead(()=>ledger.beginRequest({requestId,endpointId:target.endpointId,deviceId:target.deviceId,displayName:target.displayName,text:String(r.text),
        ...(voiceScope?{voiceScope}:{}),...(phoneRoom?{phoneRoom}:{}),...(access?{access}:{}),...(deps.sentBy?{sentBy:deps.sentBy}:{})},now()));
      if(saved?.access)access=saved.access;
    }
    let receipt:OpsRequestReceipt;
    try{receipt=await remote(operation as 'submit'|'status'|'wait',r,active,deviceId,access);}
    catch(error){
      // A failed transport read can still return this device's verified final answer for the original recipient.
      if((operation==='status'||operation==='wait')&&!binding&&error instanceof AgentDialogueHostError&&
        (error.code==='AGENT_DIALOGUE_CONTROL_UNREACHED'||error.code==='AGENT_DIALOGUE_CONTROL_TIMEOUT')){
        const saved=await ledger?.requestTerminalReceipt?.(requestId,deviceId,now(),voiceScope).catch(()=>null);
        if(saved){
          if(!(await active()))throw new OpsRequestError('OPS_REQUEST_CALLER_ENDED',CALLER_ENDED);
          return response({receipt:saved});
        }
      }
      // A failed submit says whether it left this Mac; a failed read only says that this check did not answer.
      if(ledger)await note(()=>ledger.recordRequest(requestId,operation==='submit'?{failure:failureOf(error)}:{check:failureOf(error)},now(),deviceId));
      throw error;
    }
    if(ledger)await note(()=>ledger.recordRequest(requestId,{receipt},now(),deviceId));
    return response({receipt});
  };
  // Host-internal bindings from the authorized original row or the room's selected device.
  return Object.assign(dispatch,{
    readOriginal:({endpointId,requestId,deviceId}:{endpointId:string;requestId:string;deviceId:string},active:OpsRequestActivity)=>
      dispatch({operation:'wait',endpointId,requestId,timeoutMs:0},active,undefined,undefined,{operation:'wait',deviceId}),
    submitToDevice:(request:unknown,deviceId:string,active?:OpsRequestActivity,phoneRoom?:PhoneRoomRequestOwner,access?:typeof OPS_EXTERNAL_QUESTION_ACCESS)=>
      dispatch(request,active,undefined,phoneRoom,{operation:'submit',deviceId,access}),
    retryScheduledHall:(report:{fanoutId:string;question:string;endpointIds:string[]},active:OpsRequestActivity)=>
      dispatch({operation:'ask',...report},active,undefined,undefined,{operation:'ask'}),
  });
}

/** The app's control route keeps an OPS refusal's code and message (it would otherwise say only "failed"). */
export function opsRequestFailure(error:unknown):{code:string;error:string}|null{
  return error instanceof OpsRequestError?{code:error.code,error:error.message}:null;
}
/**
 * The failure answer of `/api/agent-dialogue/control`. The OPS composer acts on the code (not-found offers a new
 * task), so this is the one place that keeps it; an unknown error keeps its text off the wire.
 */
export function communityControlRouteFailure(error:unknown):{status:number;body:{success:false;code:string;error:string;outcome?:OpsRequestFailureOutcome}}{
  // The route serves every control kind; say whether it reached the other device only when that is actually known.
  const known=error instanceof AgentDialogueHostError,
    delivery=error instanceof OpsRequestError||known&&(error.delivery||DIALOGUE_NOT_SENT.has(error.code))?{outcome:opsRequestFailureOutcome(error)}:{};
  const ops=opsRequestFailure(error);if(ops)return {status:400,body:{success:false,...ops,...delivery}};
  return {status:known?error.status:400,body:{success:false,code:known?error.code:'AGENT_DIALOGUE_CONTROL_FAILED',
    error:known?error.message:'다른 기기 제어 요청을 처리하지 못했습니다.',...delivery}};
}

/** Actual local MCP HTTP boundary, also used by isolated integration fixtures. */
export async function handleOpsRequestMcpHttp(req:Request,options:{authorize:(token:string|null)=>boolean;dispatch:(value:unknown,active:()=>boolean)=>Promise<Record<string,unknown>>;headers?:HeadersInit}):Promise<Response>{
  const headers=new Headers(options.headers);headers.set('Cache-Control','no-store');
  const active=()=>!req.headers.has('origin')&&options.authorize(req.headers.get('X-AgentsToZ-Control-Profile'));
  if(req.method!=='POST'||!active())return Response.json({success:false,error:'OPS MCP 연결 권한이 필요합니다.'},{status:403,headers});
  let operation:unknown;
  try{
    const raw=await req.text();if(Buffer.byteLength(raw)>65_536)throw new OpsRequestError('OPS_REQUEST_INVALID','OPS 작업 요청이 너무 큽니다.');
    let value:unknown;try{value=JSON.parse(raw);}catch{throw new OpsRequestError('OPS_REQUEST_INVALID','OPS 작업 요청을 확인하세요.');}
    operation=(value as {operation?:unknown}|null)?.operation;
    // `attention` names why a needs-attention receipt waits (src/opsAttention.ts); only this local MCP answer carries it.
    const result=withOpsAttention(await options.dispatch(value,active));
    return Response.json({success:true,...result},{headers});
  }catch(error){
    const message=error instanceof Error?error.message:'OPS 작업 요청을 처리하지 못했습니다.';
    // Only calls that talk to another device have a delivery outcome; a local complete or device list does not.
    if(!REMOTE_OPERATIONS.has(String(operation)))
      return Response.json({success:false,version:OPS_REQUEST_VERSION,code:opsRequestFailureCode(error),error:message},{status:400,headers});
    const outcome=opsRequestFailureOutcome(error);
    return Response.json({success:false,version:OPS_REQUEST_VERSION,code:opsRequestFailureCode(error),outcome,
      error:message+opsRequestOutcomeSentence(operation,outcome,message)},{status:400,headers});
  }
}
