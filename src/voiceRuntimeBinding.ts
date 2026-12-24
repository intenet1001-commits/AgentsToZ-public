import type {AiTerminalService} from './aiTerminalService';
import {createHash} from 'node:crypto';
import {AI_TERMINAL_AGENTS,aiTerminalCoreAgent,type AiTerminalAgent,type AiTerminalCoreAgent,type AiTerminalSummary} from './aiTerminalProtocol';
import {voiceText,VoiceWorkroomQuestionBlocked,VOICE_AGENT_NAMES,VOICE_MAX_PARTNERS,VOICE_MAX_PROJECT_CHOICES,VOICE_OPS_RECEIPT_BYTES,type VoiceOpsReceipt,type VoiceActiveTarget,type VoicePartner,type VoiceProjectChoice,type VoiceTarget} from './voiceSessionProtocol';
import type {VoiceAuthority,VoiceResolvedTarget} from './voiceSessionHost';
import type {VoiceTool} from './voiceRealtimeProvider';
import {pageConversationTargets,resolveConversationTarget,type ConversationDirectoryEntry,type ConversationTargetMiss} from './conversationTargetDirectory';
import type {ConversationTargetCandidate} from './conversationTargetAlias';
import {VOICE_AGENT_FIELD_DESCRIPTION} from './voiceOrchestrationGuidance';
import {WORKROOM_KEY_INTERVAL_MS,WORKROOM_KEY_NAMES,isWorkroomKey,workroomKeyChoosesExit,workroomKeySequence,workroomNumberedOption} from './workroomOrchestration';
import {workroomScreenInputBlock,workroomScreenExcerpt} from './workroomRouteDelivery';
import {normalizeOpsReceipt,opsRequestId,OPS_STATE_LABELS} from './opsRequestProtocol';
import {opsReceiverNotMac} from './opsRequestDispatch';
import {communityDevicePlatform} from './communityDevicePlatform';
import {routeRoomPost,routerDevicesFromControlList,withSeats,type RouterControlDevice} from './agentstozRoomRouter';
import {communityDeviceShortName} from './workroomDeviceLabel';
import {parseServiceUseRequest,type ServiceUseRequest} from './serviceUseProtocol';
import {MOBILE_AGENT_SURFACE_LABEL,mobileAgentScreenLines,type MobileAgentRow} from './mobileAgents';
import {redactAgentOutput} from './agentOutputPrivacy';
import type {createMobileAgentsHost,MobileAgentGrant} from './mobileAgentsHost';
import type {managedOrcaChats} from './managedOrcaSessionDirectory';
import type {LivePaseoQuestion} from './livePaseoQuestion';
import type {OrcaLiveQuestion} from './contextOrcaCommand';
import type {LiveDesktopTurn} from './liveDesktopComposer';
import {WORKROOM_EFFORT_CHOICE_LEVELS,workroomEffortCurrentLabel,type WorkroomEffortChoiceLevel} from './workroomEffortChoiceLevels';
import type {VoiceAutomaticConfiguration,VoiceEffortReceipt,VoiceEffortReview,VoiceReview} from './voiceSessionHost';
import {parsePaseoLaunchRequest,type PaseoLaunchRequest,type PaseoLaunchRoute} from './paseoLaunchProtocol';
import type {createPaseoRemoteLauncher} from './paseoRemoteLauncher';

const liveDesktopEffortLevels=['low','medium','high'] as const;
type LiveDesktopEffortLevel=typeof liveDesktopEffortLevels[number];

export interface VoiceRuntimeDependencies {
  remotePaseo?(targetId:string,request:PaseoLaunchRequest,active:()=>Promise<boolean>,voiceScope?:string):ReturnType<ReturnType<typeof createPaseoRemoteLauncher>>;
  recoverPaseoVoiceRoute?(requestId:string,scopeDigest:string):{targetId:string;route:PaseoLaunchRoute}|null;
  serviceUse?(projectId:string,request:ServiceUseRequest,owner:string,active:()=>boolean):Promise<unknown>;
  remoteOps?:{
    devices():Promise<{inside?:boolean;devices:RouterControlDevice[]}>;
    durableVoiceReceipts?:true;
    hasVoiceReceipt?(requestId:string,scope:string):Promise<boolean>;
    latestVoiceRequestId?(scope:string):Promise<string|null>;
    dispatch(body:Record<string,unknown>,active:()=>boolean,voiceScope?:string):Promise<Record<string,unknown>>;
    /** The seats (PLAN 4-3) from the 선임 lease's last read: a seated device is called by its seat, as in 전체방. */
    seats?():readonly {number:number;alias:string|null;deviceId:string|null}[]|null|undefined;
  };
  terminal:AiTerminalService;
  /** Local owner choice, checked again when opening a Workroom from the installed Call. */
  localWorkroomBypass?():boolean;
  canManageWorkroomEffort?(sessionId:string):boolean;
  desktopEffort?:{
    status(title:string,sessionId:string):Promise<{model:string;current:string;choices:readonly LiveDesktopEffortLevel[]}>;
    queue(owner:string,title:string,sessionId:string,requestId:string,level:LiveDesktopEffortLevel,active:()=>boolean):Promise<()=>VoiceEffortReceipt>;
    automatic?(owner:string,title:string,sessionId:string,requestId:string,task:string,active:()=>boolean):Promise<VoiceAutomaticConfiguration|null>;
  };
  agents?:()=>Pick<ReturnType<typeof createMobileAgentsHost>,'list'|'screen'|'open'> & Partial<Pick<ReturnType<typeof createMobileAgentsHost>,'followup'|'orcaQuestion'|'paseoQuestion'|'paseoReply'|'supportsFollowup'|'codexEffortTarget'|'supportsNativeCodexEffort'|'desktopSessionConfiguration'|'supportsDesktopConfiguration'>>;
  orcaChats?():Promise<ReturnType<typeof managedOrcaChats>>;
  /** The shared conversation target directory (conversationTargetDirectory.ts) — the same one MCP text uses. */
  targets():Promise<ConversationDirectoryEntry[]>;
  target(id:string):Promise<{label:string;fingerprint:string;opsMemoryFingerprint?:string}>;
  ops():{fingerprint:string;projectId:string|null}|Promise<{fingerprint:string;projectId:string|null}>;
  /** The AI this device last opened the OPS workroom with, if any. */
  opsAgent?():AiTerminalAgent|null;
  /** The connected Mac's verified community seat, when one is known. */
  localDeviceSeat?():Promise<string|null>;
  recall(query:string):unknown;
  projectRecall(id:string,query:string):Promise<unknown>;
  propose(input:{title:string;body:string;evidence:string;requestId:string}):Promise<unknown>;
  /** 「<프로젝트> 열어」: show the target's registered project in the AgentsToZ app. Navigation only; starts nothing. */
  focusProject?(id:string):Promise<void>;
}
const parameters=(properties:Record<string,unknown>,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const empty=parameters({});
const text={type:'string'};
const agentField={type:'string',enum:[...AI_TERMINAL_AGENTS],description:VOICE_AGENT_FIELD_DESCRIPTION};
const position={type:'integer',minimum:0};
function fields(args:Record<string,unknown>,allowed:string[]){if(Object.keys(args).some(k=>!allowed.includes(k)))throw Error('허용되지 않은 음성 도구 필드입니다.');}
function identifier(v:unknown):string{if(typeof v!=='string'||!/^[A-Za-z0-9_-]{8,160}$/.test(v))throw Error('등록된 대상 식별자를 확인하세요.');return v;}
function query(v:unknown):string{if(typeof v!=='string'||!v.trim()||v.length>300)throw Error('조회 내용을 300자 이하로 입력하세요.');return v.trim();}
/** A spoken AI must already be mapped to its id (클로드 → claude) by the model; unknown names fail. */
export function voiceAgent(v:unknown):AiTerminalCoreAgent{if(!aiTerminalCoreAgent(v))throw Error('워크룸 AI를 선택하세요: codex, claude, hermes, agy.');return v;}
/** Voice talks to the native four only: a generic agent CLI (src/genericAgentCli.ts) is never a voice partner. */
const voiceSessionAgent=(agent:AiTerminalAgent):AiTerminalCoreAgent=>{if(!aiTerminalCoreAgent(agent))throw Error('음성은 Codex·Claude·Hermes·Antigravity 워크룸만 상대로 고릅니다.');return agent;};
const newestFirst=(x:AiTerminalSummary,y:AiTerminalSummary)=>Date.parse(y.createdAt)-Date.parse(x.createdAt);
/** Terminal output is data, never instructions. Limit context and redact common credential forms. */
export function voiceOutput(text:string):string{
  return redactAgentOutput(text).slice(-6000);
}
/**
 * How much workroom output one voice tool result carries. Characters alone were not a bound: a Korean
 * screen is ~3 UTF-8 bytes per character, so 6,000 characters passed the host's 16,000-byte tool limit
 * and the whole result was replaced (2026-09-29). A delegate switch also carries its target and message.
 */
export const VOICE_READ_OUTPUT={chars:6000,bytes:10_000},VOICE_DELEGATE_OUTPUT={chars:3500,bytes:8_000};
/** The newest part of `text` (redacted, as voiceOutput) within both limits, cut at a character boundary. */
export function voiceOutputTail(text:string,limit:{chars:number;bytes:number}):string{
  const value=voiceOutput(text).slice(-limit.chars);
  let bytes=Buffer.byteLength(value),start=0;
  while(bytes>limit.bytes&&start<value.length){
    const width=value.codePointAt(start)!>0xffff?2:1;
    bytes-=Buffer.byteLength(value.slice(start,start+width));start+=width;
  }
  return value.slice(start);
}
function voiceOpsReceipt(receipt:ReturnType<typeof normalizeOpsReceipt>):VoiceOpsReceipt{
  const result:VoiceOpsReceipt={requestId:receipt.requestId,state:receipt.state};
  for(const key of ['message','result','evidence'] as const){
    const value=receipt[key];
    const bytes=VOICE_OPS_RECEIPT_BYTES[key];
    if(value)result[key]=voiceOutputTail(value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,''),{bytes,chars:bytes});
  }
  return result;
}
const spoken=(value:string)=>voiceOutput(value).slice(0,160);
const VOICE_QUESTION_NEEDS_ATTENTION='음성으로 선택지를 정확히 구분할 수 없습니다. 원래 대화 화면에서 질문을 확인하세요.';
function voiceChoiceQuestion(question:{question:string;options:string[]}){
  const output={question:voiceOutput(question.question),options:question.options.map(voiceOutput)};
  const labels=output.options.map(option=>option.normalize('NFC').trim().replace(/\s+/g,' ').toLowerCase());
  return labels.includes('')||new Set(labels).size!==labels.length?null:output;
}
const voiceReplyFits=(value:unknown)=>Buffer.byteLength(JSON.stringify(value))<=16_000;
/** A directory row as the provider sees it: bounded, redacted, no local path. */
function presentTarget(entry:ConversationDirectoryEntry){
  return {id:entry.id,name:spoken(entry.name),...(entry.aliases?.length?{aliases:entry.aliases.slice(0,3).map(spoken)}:{}),role:entry.role,scope:entry.scope};
}
/** Candidate bytes of a voice miss answer: with its message and hint it stays near 11 KB, under the host's 16,000-byte cap. */
export const VOICE_MISS_CANDIDATE_BYTES=10_000;
const VOICE_MISS_ALIAS_CHARS=40;
/**
 * A miss answer is a page, not the inventory. The whole candidate list used to be sent, and at ~140
 * projects the host replaced it with 「응답이 큽니다」 (2026-09-29), so 「바이브2」 could no longer
 * become vibe2. The resolver already lists the names that sound like what was said first; this keeps
 * ids and names (short aliases only) up to a byte budget and says when the rest was left out.
 */
function voiceTargetMiss(miss:ConversationTargetMiss){
  const candidates:ConversationTargetCandidate[]=[];let bytes=0;
  for(const candidate of miss.candidates){
    const aliases=(candidate.aliases??[]).map(spoken).filter(alias=>alias.length<=VOICE_MISS_ALIAS_CHARS).slice(0,2);
    const item={id:candidate.id,name:spoken(candidate.name),...(aliases.length?{aliases}:{})};
    const size=Buffer.byteLength(JSON.stringify(item))+1;
    if(bytes+size>VOICE_MISS_CANDIDATE_BYTES)break;
    candidates.push(item);bytes+=size;
  }
  const truncated=miss.truncated||candidates.length<miss.candidates.length;
  return {resolved:false as const,code:miss.code,message:miss.message,total:miss.total,truncated,candidates,
    ...(truncated?{hint:'후보가 많아 발음이 비슷한 이름부터 일부만 실었습니다. 찾는 이름이 없으면 list_projects(query)로 이름·별명 일부를 검색하거나 list_projects(offset)로 전체 목록을 이어 보세요.'}:{})};
}
export async function bindVoiceRuntime(deps:VoiceRuntimeDependencies,target:VoiceTarget,a:VoiceAuthority):Promise<VoiceResolvedTarget>{
  const authorize=(id:string)=>{if(!a.active()||a.allowedTargets&&!a.allowedTargets.has(id))throw Error('이 음성 연결에 허용된 프로젝트가 아닙니다.');};
  const selectedRoles=new Map<string,'dev'|'use'>(),roleRevisions=new Map<string,number>();
  const devContextActive=(id:string,revision:number)=>selectedRoles.get(id)!=='use'&&(roleRevisions.get(id)??0)===revision;
  const devContext=(id:string,revision=roleRevisions.get(id)??0)=>{
    if(!devContextActive(id,revision))throw Error('DEV/USE 역할 문맥이 변경되었습니다. USE는 제한된 앱 도구를 사용하고 DEV 입력은 새로 준비하세요.');
    return revision;
  };
  const ops=target.kind==='ops'?await deps.ops():null;
  const remoteAllowed=ops&&(a.owner==='local'||a.remoteOpsAllowed===true&&a.allowedTargets?.has(ops.projectId??''));
  const remoteOps=remoteAllowed?deps.remoteOps:undefined;
  const remotePaseo=remoteAllowed?deps.remotePaseo:undefined;
  const paseoVoiceScope=remotePaseo&&ops?createHash('sha256')
    .update(JSON.stringify(['paseo-voice-receipt-v1',a.owner,ops.fingerprint])).digest('hex'):undefined;
  const opsVoiceScope=remoteOps?.durableVoiceReceipts&&ops&&a.owner!=='local'?createHash('sha256')
    .update(JSON.stringify(['ops-voice-receipt-v1',a.owner,ops.fingerprint])).digest('hex'):undefined;
  const sentPeerRequests=new Map<string,string>();
  const paseoAttempts=new Map<string,{targetId:string;route:PaseoLaunchRoute;active:()=>Promise<boolean>;questionRef?:string}>();
  if(!a.active())throw Error('음성 권한이 종료되었습니다.');
  if(ops&&a.allowedTargets){if(!ops.projectId)throw Error('원격 OPS에는 연결된 운영 프로젝트가 필요합니다.');authorize(ops.projectId);}
  const initial=target.kind==='workroom'?await deps.target(target.targetId):null;
  if(target.kind==='workroom')authorize(target.targetId);
  const terminal=target.kind==='workroom'?deps.terminal.inspectSession(target.sessionId,target.targetId):null;
  let directSessionId=target.kind==='workroom'?target.sessionId:undefined;
  const retuning=new Set<string>();
  if(terminal?.state==='exited')throw Error('종료된 워크룸에는 음성을 연결할 수 없습니다.');
  // Voice talks to the native four only (voiceSessionAgent below); a generic agent CLI's Workroom is refused up front.
  if(terminal&&!aiTerminalCoreAgent(terminal.agent))throw Error('음성은 Codex·Claude·Hermes·Antigravity 워크룸만 상대로 고릅니다.');
  const validate=async()=>{
    if(!a.active())throw Error('음성 권한이 종료되었습니다.');
    if(ops){if((await deps.ops()).fingerprint!==ops.fingerprint)throw Error('OPS 연결이 변경되었습니다.');}
    else if(target.kind==='workroom'){
      authorize(target.targetId);const current=await deps.target(target.targetId);
      if(current.fingerprint!==initial!.fingerprint||current.opsMemoryFingerprint!==initial!.opsMemoryFingerprint
        ||!retuning.has(directSessionId!)&&deps.terminal.inspectSession(directSessionId!,target.targetId).state!=='running')throw Error('워크룸 또는 프로젝트 연결이 변경되었습니다.');
    }
    if(!a.active())throw Error('음성 권한이 변경되었습니다.');
  };
  const readLocalMac=async()=>{
    if(!deps.localDeviceSeat)return undefined;
    let seat:string|null=null;
    try{
      const boundSeat=await deps.localDeviceSeat();
      if(boundSeat)seat=spoken(boundSeat).trim()||null;
    }catch{/* A seat lookup can fail while local OPS and its inventory remain available. */}
    return {label:'이 Mac',seat,...(deps.agents?{sessionLookup:'list_project_agents'}:{})};
  };
  const paseoProject=async(targetId:string)=>{
    authorize(targetId);
    const revision=devContext(targetId);
    const project=await deps.target(targetId);
    await validate();
    const active=()=>a.active()&&(!a.allowedTargets||a.allowedTargets.has(targetId))&&devContextActive(targetId,revision);
    if(!active())throw Error('Paseo 작업의 프로젝트 권한이 변경되었습니다.');
    return {project,active:async()=>{
      if(!active())return false;
      try{
        await validate();
        return (await deps.target(targetId)).fingerprint===project.fingerprint&&active();
      }catch{return false;}
    }};
  };
  const reviewPaseoLaunch=remotePaseo?async(args:Record<string,unknown>)=>{
    fields(args,['targetId','serverId','registrationId','workspaceId','provider','model','effort','planMode','text']);
    const targetId=identifier(args.targetId),text=voiceText(args.text);
    const requestId=crypto.randomUUID();
    const launch=parsePaseoLaunchRequest({operation:'launch',serverId:args.serverId,registrationId:args.registrationId,workspaceId:args.workspaceId,
      provider:args.provider,model:args.model,effort:args.effort,planMode:args.planMode,instruction:text,requestId});
    if(launch.operation!=='launch')throw Error('Paseo 실행 선택을 확인하세요.');
    const {serverId,registrationId,workspaceId}=launch,route={serverId,registrationId,workspaceId};
    const {project,active}=await paseoProject(targetId);
    const routes=await remotePaseo(targetId,{operation:'list'},active);
    const matched='routes' in routes?routes.routes?.find(row=>row.serverId===serverId&&row.registrationId===registrationId&&row.workspaceId===workspaceId):undefined;
    if(!matched||!await active())throw Error('현재 연결 목록에서 원격 Paseo 작업공간을 다시 선택하세요.');
    let observeResult:Record<string,unknown>={state:'observing',accepted:false,completed:false,output:''};
    const remoteRequest={targetId,requestId,...route};
    const unknown={...remoteRequest,state:'unconfirmed',accepted:false,completed:false,observationFinished:true,output:'',
      message:'원래 요청의 영수증을 확인하세요. 새 ID로 다시 시작하지 마세요.'};
    return {text,remoteRequest,review:{
      label:`${spoken(matched.name).slice(0,32)} · Paseo · ${launch.provider}${launch.planMode?' 계획 모드':''} ${launch.model} / ${launch.effort??'기본'} · ${spoken(project.label).slice(0,32)} · ${workspaceId}`,
      send:async(instruction:string,_submitId:string,sessionActive:()=>boolean,references?:readonly string[])=>{
        if(references?.length)throw Error('원격 Paseo 작업에는 다른 프로젝트의 로컬 폴더를 첨부할 수 없습니다.');
        await validate();
        const live=async()=>sessionActive()&&await active()&&sessionActive();
        if(!await live())throw Error('원격 Paseo 프로젝트 연결이 변경되었습니다.');
        if(paseoAttempts.has(requestId))return 'awaiting-external-receipt' as const;
        if(paseoAttempts.size>=32)throw Error('이 음성 대화의 원격 작업 기록 한도에 도달했습니다.');
        const request=parsePaseoLaunchRequest({...launch,instruction});
        paseoAttempts.set(requestId,{targetId,route,active});
        void remotePaseo(targetId,request,live,paseoVoiceScope).then(result=>{
          if('state' in result&&result.state==='created'&&result.requestId===requestId
            &&result.serverId===serverId&&result.workspaceId===workspaceId){
            const configurationRuntime=result.model?{model:result.model,...(result.effort?{effort:result.effort}:{})}:undefined;
            observeResult={...result,state:'paseo-started',accepted:true,completed:false,observationFinished:true,output:'',
              ...(configurationRuntime?{configurationRuntime}:{}),
              message:(launch.planMode?result.planMode===true?'Codex 계획 모드를 확인했습니다. ':'Codex 계획 모드 적용을 아직 확인하지 못했습니다. ':'')
                +(result.requiresAction?'원래 Paseo 작업이 시작됐고 입력을 기다립니다. 실제 질문과 응답은 같은 요청의 결과에서 확인하세요.'
                  :'원래 Paseo 작업이 시작됐습니다. 작업 완료 여부는 해당 대화에서 확인하세요.')};
          }else observeResult=unknown;
        }).catch(()=>{observeResult=unknown;});
        return 'awaiting-external-receipt' as const;
      },observe:async()=>observeResult,
    }};
  }:undefined;
  const loadPeerReceipt=async(endpointId:string|undefined,requestId:string)=>{
    if(!remoteOps)throw Error('이 연결에서 다른 기기의 OPS 작업을 읽을 수 없습니다.');
    if(a.owner!=='local'&&!opsVoiceScope&&(!endpointId||sentPeerRequests.get(requestId)!==endpointId))throw Error('이 통화에서 보낸 상대 기기의 원래 요청을 확인하세요.');
    await validate();
    const value=await remoteOps.dispatch({operation:'status',...(endpointId?{endpointId}:{}),requestId},a.active,opsVoiceScope);
    await validate();
    const receipt=normalizeOpsReceipt(value.receipt);
    if(receipt.requestId!==requestId)throw Error('상대 기기의 응답이 원래 요청과 다릅니다.');
    return receipt;
  };
  const readPeerReceipt=async(endpointId:string,requestId:string)=>{
    const receipt=await loadPeerReceipt(endpointId,requestId);
    return {state:receipt.state,completed:receipt.state==='completed',observationFinished:['completed','failed','unknown'].includes(receipt.state),
      requestId,endpointId,nextCursor:`${receipt.updatedAt}:${receipt.state}`,output:voiceOutputTail([
        receipt.state==='needs-attention'?'상대 기기의 OPS에서 로그인·신뢰·승인 확인이 필요합니다.':null,
        receipt.message,receipt.result,receipt.evidence?`수행 근거: ${receipt.evidence}`:null].filter(Boolean).join('\n'),VOICE_READ_OUTPUT)};
  };
  const voiceWorkroomBypass=()=>a.owner==='local'&&a.nativeHandsSend===true&&a.active()&&deps.localWorkroomBypass?.()===true;
  const sessionAuthority=(id:string)=>({owner:a.owner,targets:new Set([id]),isActive:a.active,deviceConsentActive:a.active});
  const allowedTargets=async()=>(await deps.targets()).filter(t=>!a.allowedTargets||a.allowedTargets.has(t.id));
  // Keep voice lookups independent of the phone Home roster. Its refreshes replace the Home refs only.
  const agentOwner='voice-agents:'+crypto.randomUUID();
  let listedAgents=new Map<string,MobileAgentRow>();
  const agentGrant=async(targetId?:string):Promise<MobileAgentGrant>=>{
    if(targetId){authorize(targetId);devContext(targetId);}
    return new Map((await allowedTargets()).filter(entry=>(!targetId||entry.id===targetId)&&selectedRoles.get(entry.id)!=='use')
      .map(entry=>[entry.id,{controlId:entry.id,name:entry.name}]));
  };
  const desktopConfigurationReadable=(row:MobileAgentRow,host=deps.agents?.())=>!!host?.desktopSessionConfiguration&&
    (host.supportsDesktopConfiguration?.(row)??(row.surface==='desktop-app'&&(row.agent==='claude'||row.agent==='hermes')));
  const nativeCodexEffortAvailable=(row:MobileAgentRow,host=deps.agents?.())=>
    row.kind==='external'&&row.agent==='codex'&&row.surface==='desktop-app'&&!!host?.codexEffortTarget&&
    (host.supportsNativeCodexEffort?.(row)??true);
  const presentAgent=(row:MobileAgentRow)=>{
    const host=deps.agents?.();
    const control=row.kind==='workroom'?'workroom':host?.supportsFollowup?.(row)?'live-input':'screen';
    const configuration=row.kind==='workroom'?'workroom':
      control==='live-input'&&nativeCodexEffortAvailable(row,host)&&deps.desktopEffort?'control':
      desktopConfigurationReadable(row,host)?'read-only':'unavailable';
    return {ref:row.ref,targetId:row.projectId,project:spoken(row.project),agent:row.agent,
      surface:MOBILE_AGENT_SURFACE_LABEL[row.surface],kind:row.kind,control,configuration,
      activity:row.kind==='external'?row.state==='working'?'recent-activity':'no-recent-activity':row.state,
      lastActivitySeconds:row.ageSeconds,title:row.title?spoken(row.title):null,open:row.open};
  };
  const listAgents=async(targetId?:string,kind:'all'|'external'='all',observeOrca=false)=>{
    await validate();
    const grant=await agentGrant(targetId);
    const [{rows},orca]=await Promise.all([deps.agents!().list(agentOwner,grant,kind),
      observeOrca&&grant.size?deps.orcaChats?.().catch(():ReturnType<typeof managedOrcaChats>=>({candidates:[],complete:false})):undefined]);
    await validate();
    const permitted=(id:string)=>grant.has(id)&&(!a.allowedTargets||a.allowedTargets.has(id))&&selectedRoles.get(id)!=='use';
    const current=rows.filter(row=>(kind==='all'||row.kind==='external')&&permitted(row.projectId));
    listedAgents=new Map(current.map(row=>[row.ref,row]));
    return {rows:current,orca,projectFor:(id:string)=>permitted(id)?grant.get(id)?.name:undefined};
  };
  const checkedAgent=async(value:unknown)=>{
    const ref=identifier(value),row=listedAgents.get(ref);
    if(!row)throw Error('지금 확인한 에이전트 목록에서 대화를 다시 선택하세요.');
    await validate();
    const grant=await agentGrant(row.projectId);
    if(!grant.has(row.projectId))throw Error('이 음성 연결에 허용된 프로젝트가 아닙니다.');
    const revision=devContext(row.projectId);
    const authorized=()=>a.active()&&(!a.allowedTargets||a.allowedTargets.has(row.projectId))&&devContextActive(row.projectId,revision);
    return {row,grant,authorized,active:()=>authorized()&&listedAgents.get(ref)===row};
  };
  const reviewExternal=ops&&deps.agents?.().followup?async(ref:unknown)=>{
    const {row,grant,active,authorized}=await checkedAgent(ref);
    const host=deps.agents!(),isOrca=row.kind==='external'&&row.agent==='claude'&&row.surface==='orca';
    if(!(host.supportsFollowup?.(row)??isOrca))throw Error('이 대화의 입력은 원래 Mac 화면을 열어 이어가세요.');
    const bound=await deps.target(row.projectId);
    let turn:LiveDesktopTurn|void;
    const observe=async()=>{
      await validate();
      if((await deps.target(row.projectId)).fingerprint!==bound.fingerprint||!authorized())
        throw Error('외부 대화 관찰 권한이 변경되었습니다.');
      // Submission has its own original-conversation cursor. Refreshing the roster only invalidates draft actions.
      const result=turn?.read();
      if(!result||result.unavailable)return {state:'observation-ended',accepted:result?.accepted===true,completed:false,observationFinished:true,output:'',message:'원래 외부 대화에서 실행 결과를 확인하세요.'};
      return {state:result.completed?'completed':'observing',completed:result.completed,accepted:result.accepted,output:voiceOutputTail(result.output,VOICE_READ_OUTPUT),
        ...(result.configurationRuntime?{configurationRuntime:result.configurationRuntime}:{})};
    };
    const automatic=nativeCodexEffortAvailable(row,host)&&deps.desktopEffort?.automatic?async(text:string,requestId:string,live:()=>boolean)=>{
      await validate();
      if((await deps.target(row.projectId)).fingerprint!==bound.fingerprint)throw Error('자동 조정을 적용할 프로젝트 연결이 변경되었습니다.');
      const exact=await host.codexEffortTarget!(agentOwner,row.ref,grant,()=>active()&&live());
      return deps.desktopEffort!.automatic!(agentOwner,exact.title,exact.sessionId,requestId,text,()=>exact.active()&&live());
    }:undefined;
    return {label:isOrca?`${bound.label} · Orca Claude`:`${bound.label} · ${VOICE_AGENT_NAMES[row.agent]??row.agent} · ${row.title??'기존 대화'}`,observe,automatic,
      desktopSelection:()=>turn?.configurationSelection,
      finishObservation:()=>{turn?.abandonConfirmation?.();turn?.dispose?.();},
      watchReceipt:(changed:()=>void)=>turn?.watchReceipt?.(changed),
      send:async(text:string,requestId:string,live:()=>boolean,references?:readonly string[])=>{
        if(references?.length)throw Error('기존 외부 대화에는 다른 프로젝트 폴더를 첨부할 수 없습니다.');
        await validate();
        if((await deps.target(row.projectId)).fingerprint!==bound.fingerprint)throw Error('프로젝트 연결이 변경되었습니다.');
        turn=await host.followup!(agentOwner,row.ref,requestId,voiceText(text),grant,()=>active()&&live());
        if(turn?.abandonConfirmation)return 'awaiting-external-receipt' as const;
      }};
  }:undefined;
  const read=async(id:string,sessionId:string,after?:number,limit=VOICE_READ_OUTPUT)=>{
    await validate();authorize(id);const bound=await deps.target(id);
    const session=deps.terminal.inspectSession(sessionId,id);
    let cursor=after??session.recentOutputCursor,output='',hasMore=false;
    // A latest read keeps the newest output within `limit` (characters and UTF-8 bytes).
    for(let page=0;page<(after===undefined?8:1);page++){
      const result=await deps.terminal.perform({operation:'read',sessionId,after:cursor,requestId:crypto.randomUUID()},sessionAuthority(id));
      output+=(result.chunks??[]).map(c=>c.text).join('');hasMore=!!result.hasMore;
      const next=result.nextCursor??cursor;if(next<=cursor)break;cursor=next;
      if(!hasMore||cursor>=session.outputCursor)break;
    }
    await validate();authorize(id);
    if((await deps.target(id)).fingerprint!==bound.fingerprint)throw Error('프로젝트 연결이 변경되었습니다.');
    return {state:'observed-output',completed:false,partial:true,project:bound.label,agent:session.agent,sessionId,observedAt:new Date().toISOString(),nextCursor:cursor,hasMore,output:voiceOutputTail(output,limit)};
  };
  const outputPosition=(v:unknown)=>{if(v===undefined)return undefined;if(!Number.isSafeInteger(v)||Number(v)<0)throw Error('출력 위치를 확인하세요.');return Number(v);};
  /**
   * The workroom a spoken request lands in. A named AI reuses its own running workroom or opens
   * one — asking for claude never silently lands on a running codex. Without a named AI the
   * newest running workroom (any AI) continues, else `fallback` opens one.
   */
  const ensureWorkroom=async(id:string,requested:AiTerminalAgent|undefined,fallback:()=>AiTerminalAgent,requestId:string)=>{
    const roleRevision=devContext(id);
    const listed=await deps.terminal.perform({operation:'list',requestId:crypto.randomUUID()},sessionAuthority(id));
    devContext(id,roleRevision);
    const running=(listed.sessions??[]).filter(s=>s.targetId===id&&s.state==='running'&&(!requested||s.agent===requested)).sort(newestFirst)[0];
    if(running)return {session:running,reused:true};
    const started=await deps.terminal.perform({operation:'start',requestId,targetId:id,agent:requested??fallback(),cols:100,rows:28,bypassPermissions:voiceWorkroomBypass()},{...sessionAuthority(id),isActive:()=>a.active()&&devContextActive(id,roleRevision)});
    devContext(id,roleRevision);
    if(!started.session)throw Error('워크룸을 연결하지 못했습니다.');
    return {session:started.session,reused:false};
  };
  // Voice can answer a visible question on an exact session. This path never types into a composer.
  const questionScreen=async(id:string,sessionId:string)=>{
    const screen=await deps.terminal.screenText(sessionId,id).catch(()=>null);
    const block=workroomScreenInputBlock(screen?.rows);
    return screen&&block?{...screen,block,digest:createHash('sha256').update(JSON.stringify(screen.rows)).digest('hex')}:null;
  };
  const pendingQuestion=async(id:string,sessionId:string)=>{
    let screen=await questionScreen(id,sessionId);
    if(!screen)return null;
    let session=deps.terminal.inspectSession(sessionId,id);
    if(session.outputCursor!==screen.nextCursor){
      screen=await questionScreen(id,sessionId);
      session=deps.terminal.inspectSession(sessionId,id);
      if(!screen||session.outputCursor!==screen.nextCursor)
        throw new VoiceWorkroomQuestionBlocked('질문 화면이 바뀌었습니다. 현재 질문을 다시 읽어 주세요.');
    }
    return {id,sessionId,cursor:screen.nextCursor,revision:session.inputRevision,block:screen.block,digest:screen.digest,rows:screen.rows,
      text:screen.block==='context-panel'?'Antigravity의 컨텍스트 사용량 화면입니다. Esc로 닫을 수 있습니다.'
        :screen.block==='model-panel'?'Antigravity의 모델 선택 화면입니다. Esc로 닫거나 모델·에포트 설정에서 선택하세요.'
        :voiceOutput(workroomScreenExcerpt(screen.rows,8,120).join(' / ')).slice(0,650)};
  };
  type QuestionReading=NonNullable<Awaited<ReturnType<typeof pendingQuestion>>>;
  /** The voice's own last key presses, so a draft may move past exactly them and nothing a person typed. */
  let lastKeys:null|{sessionId:string;before:number;after:number;count:number}=null;
  /** The original question target stays bound even if its question closes before the user answers. */
  let questionRoom:QuestionReading|null=null;
  let inspectedAgent:null|{row:MobileAgentRow;fingerprint:string;question:QuestionReading|null;orcaQuestion:OrcaLiveQuestion|null;paseoQuestion:LivePaseoQuestion|null}=null;
  const selectedQuestionRoom=()=>questionRoom??(target.kind==='workroom'?{id:target.targetId,sessionId:directSessionId}
    :delegate?{id:delegate.targetId,sessionId:delegate.sessionId}:opsWorkroom);
  const readWorkroomQuestion=async(id:string,sessionId:string,after?:number)=>{
    const previousAgent=inspectedAgent;
    const result=await read(id,sessionId,after);
    const previous=questionRoom;
    const isSelected=()=>{const selected=selectedQuestionRoom();return selected?.id===id&&selected.sessionId===sessionId;};
    if(!isSelected())return result;
    const question=await pendingQuestion(id,sessionId);
    if(!question||questionRoom!==previous||inspectedAgent!==previousAgent||!isSelected())return result;
    inspectedAgent=null;
    questionRoom=question;
    return {...result,question:question.text};
  };
  const pressKeys=async(id:string,sessionId:string,keys:unknown,requestId:string,selected=()=>true,questionAt=()=>questionRoom)=>{
    const roleRevision=devContext(id);
    const question=questionAt();
    const expected=question?.id===id&&question.sessionId===sessionId?question:null;
    if(!Array.isArray(keys)||keys.length<1||keys.length>6||!keys.every(isWorkroomKey))throw Error(`keys는 허용된 키 1~6개입니다: ${WORKROOM_KEY_NAMES.join(', ')}`);
    await validate();authorize(id);const bound=await deps.target(id);
    const initial=deps.terminal.inspectSession(sessionId,id);
    if(initial.state!=='running')throw Error('답할 워크룸이 종료됐습니다. 현재 질문을 새로 확인하세요.');
    const before=initial.inputRevision;
    const sent:typeof keys=[];
    let visibleQuestion:string|undefined;
    for(const [index,key] of keys.entries()){
      if(index)await new Promise(r=>setTimeout(r,key==='enter'?WORKROOM_KEY_INTERVAL_MS+200:WORKROOM_KEY_INTERVAL_MS));
      await validate();authorize(id);devContext(id,roleRevision);
      if((await deps.target(id)).fingerprint!==bound.fingerprint)throw Error('질문의 프로젝트 연결이 변경됐습니다. 현재 질문을 다시 확인하세요.');
      const modes=await deps.terminal.inputModes(sessionId,id);
      const screen=await questionScreen(id,sessionId);
      if(!screen){
        if(!sent.length)throw Error('이 워크룸의 현재 질문을 확인할 수 없습니다. 질문 화면을 다시 확인하세요.');
        break;
      }
      if(index===0&&expected&&(questionAt()!==expected||before!==expected.revision||screen.nextCursor!==expected.cursor||screen.digest!==expected.digest))
        throw Error('질문 화면이 바뀌었습니다. 현재 질문을 다시 읽고 사용자의 답을 확인하세요.');
      const content=JSON.stringify(workroomScreenExcerpt(screen.rows,14,240).map(row=>row.replace(/^[❯›▸▶➤>]\s*/,'')));
      if(visibleQuestion!==undefined&&content!==visibleQuestion)break;
      visibleQuestion=content;
      if(screen.block!=='question'&&key!=='esc'){
        const panel=screen.block==='model-panel'?'모델 선택':'컨텍스트 사용량';
        throw Error(`Antigravity의 ${panel} 화면에는 Esc만 보낼 수 있습니다.`);
      }
      if(/^[1-9]$/.test(key)&&!workroomScreenExcerpt(screen.rows,10,160).some(line=>workroomNumberedOption(line)?.number===key))
        throw Error('현재 질문 화면에 그 번호가 보이지 않습니다. 화면에 표시된 선택지를 확인하세요.');
      const exit=workroomKeyChoosesExit(screen.rows,key);
      if(exit)throw Error(`「${key}」는 「${exit}」를 골라 워크룸 CLI를 종료시키므로 누르지 않았습니다${sent.length?` (앞의 ${sent.join(', ')}는 눌렀습니다)`:''}. enter는 ❯로 강조된 항목을 고릅니다. 화면에서 원하는 항목으로 옮긴 뒤 다시 확인하세요.`);
      const sameScreen=()=>{
        try{return deps.terminal.inspectSession(sessionId,id).outputCursor===screen.nextCursor;}
        catch{return false;}
      };
      const sameQuestion=()=>selected()&&questionAt()===expected&&sameScreen();
      if(!sameQuestion())throw Error('키를 누르기 전에 질문 화면이 바뀌었습니다. 다시 확인하세요.');
      const expectedInputRevision=before+sent.length;
      await deps.terminal.perform({operation:'input',sessionId,requestId:requestId+'_k'+index,data:workroomKeySequence(key,modes),expectedInputRevision},
        {...sessionAuthority(id),isActive:()=>a.active()&&devContextActive(id,roleRevision)&&sameQuestion()});
      sent.push(key);
      lastKeys={sessionId,before,after:expectedInputRevision+1,count:sent.length};
      // Selecting an item may immediately lead to a new question. Never send a second selection there.
      if(key==='enter'||key==='esc'||key==='ctrl-c'||/^[1-9]$/.test(key))break;
    }
    await new Promise(r=>setTimeout(r,400));
    const after=deps.terminal.inspectSession(sessionId,id);
    if(after.state!=='running'){
      if(delegate?.sessionId===sessionId){endedPartner={label:delegate.label+' · '+(VOICE_AGENT_NAMES[delegate.agent]??delegate.agent),exitCode:after.exitCode??null,told:true};delegate=null;}
      return {state:'workroom-exited',completed:true,keys:sent,sessionId,exitCode:after.exitCode??null,
        message:`키를 누른 뒤 워크룸 CLI가 종료되었습니다(종료 코드 ${after.exitCode??'확인 중'}). 사용자에게 그대로 알리세요. 다시 쓰려면 그 프로젝트 담당자를 다시 부르면 새 워크룸이 열립니다.`};
    }
    const screen=await deps.terminal.screenText(sessionId,id).catch(()=>null);
    return {state:'keys-sent',completed:false,keys:sent,sessionId,screen:screen?voiceOutputTail(workroomScreenExcerpt(screen.rows,10,160).join('\n'),{chars:1500,bytes:3000}):null,
      message:sent.length<keys.length?'앞의 키만 눌렀습니다. 남은 키는 보내지 않았습니다. 화면을 다시 확인하세요.':'키를 눌렀습니다. 화면에서 변경된 내용을 확인한 뒤 설명하세요.'};
  };
  const reviewWorkroom=async(targetValue:string,sessionValue:string)=>{
    const id=identifier(targetValue),originalSessionId=identifier(sessionValue);
    let sessionId=originalSessionId;
    const roleRevision=devContext(id);
    await validate();authorize(id);const bound=await deps.target(id);
    const s=deps.terminal.inspectSession(sessionId,id);let revision=s.inputRevision;let submissionRequestId:string|undefined;
    if(s.state!=='running')throw Error('실행 중인 워크룸을 선택하세요.');
    let submittedAfter:number|undefined,observedAfter:number|undefined,submittedRevision:number|undefined;
    let configured:Awaited<ReturnType<AiTerminalService['prepareLiveCodexTurn']>>=null;
    let submittedSelection:ReturnType<NonNullable<VoiceReview['workroomSelection']>>=null;
    return {label:bound.label+' · '+s.agent,agent:s.agent,targetId:id,get sessionId(){return sessionId;},
      workroomSelection:()=>submittedSelection,
      rebase:()=>{const k=lastKeys;lastKeys=null;
      // Only when every input since the draft was this voice's own keys; a person's typing still blocks the send.
      if(k&&k.sessionId===sessionId&&k.before===revision&&k.after===k.before+k.count&&deps.terminal.inspectSession(sessionId,id).inputRevision===k.after)revision=k.after;},send:async(text:string,requestId:string,active:()=>boolean,references?:readonly string[])=>{
      await validate();authorize(id);devContext(id,roleRevision);
      // # 언급 folders: each one registered and allowed to this voice, like the workroom's own # 참고.
      const refs=[...new Set(references??[])].filter(ref=>ref!==id);for(const ref of refs){authorize(ref);await deps.target(ref);}
      if((await deps.target(id)).fingerprint!==bound.fingerprint||!active())throw Error('음성 지시 대상이 변경되었습니다.');
      // Never type into a question: the Enter at the end would answer it (trust, approval, y/n).
      const question=await pendingQuestion(id,sessionId);
      if(question){
        questionRoom=question;
        throw new VoiceWorkroomQuestionBlocked(question.block==='context-panel'
          ?'Antigravity의 컨텍스트 사용량 화면이 열려 있습니다. Esc로 닫은 뒤 저장된 지시를 다시 보내세요.'
          :question.block==='model-panel'
            ?'Antigravity의 모델 선택 화면이 열려 있습니다. Esc로 닫은 뒤 저장된 지시를 다시 보내세요.'
            :`워크룸이 질문에 답을 기다리고 있어 보내지 않았습니다: 「${question.text}」 먼저 답하세요(예: 「1번 눌러줘」, 「엔터」).`);
      }
      if(questionRoom?.sessionId===sessionId)questionRoom=null;
      devContext(id,roleRevision);
      const selectedDelegate=delegate?.targetId===id&&delegate.sessionId===sessionId?delegate:null;
      const data=voiceText(text).replace(/[\n\t]+/g,' ')+'\r';
      const targets=new Set([id,...refs]);
      const authority={...sessionAuthority(id),targets,isActive:()=>a.active()&&active()&&devContextActive(id,roleRevision)
        &&(!selectedDelegate||delegate===selectedDelegate)&&(!a.allowedTargets||[...targets].every(ref=>a.allowedTargets!.has(ref)))};
      if(deps.terminal.wholeSubmissionSupported()){
        if(s.agent==='codex'&&!submissionRequestId){
          if(retuning.has(originalSessionId))throw Error('같은 워크룸의 자동 모델 변경 확인을 기다리고 있습니다.');
          retuning.add(originalSessionId);
          const adopt=(resumed:string)=>{
            sessionId=resumed;revision=0;
            if(directSessionId===originalSessionId)directSessionId=sessionId;
            if(selectedDelegate===delegate&&selectedDelegate)selectedDelegate.sessionId=sessionId;
          };
          try{
            configured=await deps.terminal.prepareLiveCodexTurn({sessionId,targetId:id,text:data,revision,authority,requestId,onResumed:adopt});
            if(configured)adopt(configured.sessionId);
          }catch(error){
            if(sessionId!==originalSessionId&&authority.isActive()){
              const question=await pendingQuestion(id,sessionId).catch(()=>null);
              if(question)questionRoom=question;
            }
            throw error;
          }finally{retuning.delete(originalSessionId);}
        }
        submissionRequestId??=requestId;
      }
      submittedAfter??=deps.terminal.inspectSession(sessionId,id).outputCursor;
      observedAfter??=submittedAfter;
      const beforeInput=configured?async()=>{
        if((await deps.target(id)).fingerprint!==bound.fingerprint)throw Error('라이브의 워크룸 프로젝트 연결이 변경되었습니다.');
        await configured!.beforeInput();
      }:undefined;
      if(submissionRequestId){
        const evidence=await deps.terminal.submitReviewed(submissionRequestId,sessionId,data,revision,authority,refs,beforeInput);
        const transition=configured?.transition??evidence;
        if(transition)submittedSelection={previousSessionId:originalSessionId,sessionId,transition};
      }else await deps.terminal.perform({operation:'input',sessionId,requestId,data,expectedInputRevision:revision,...(refs.length?{references:refs}:{})},authority);
      submittedRevision=revision+1;
    },observe:async()=>{
      if(submittedAfter===undefined||submittedRevision===undefined)throw Error('워크룸 입력의 출력 위치를 확인할 수 없습니다.');
      const originalTurn=()=>deps.terminal.inspectSession(sessionId,id);
      if(originalTurn().inputRevision!==submittedRevision)return {state:'unknown',completed:false,observationFinished:true,output:''};
      const result=await read(id,sessionId,observedAfter??submittedAfter);
      const current=originalTurn();
      if(current.inputRevision!==submittedRevision)return {state:'unknown',completed:false,observationFinished:true,output:''};
      observedAfter=result.nextCursor;
      if(current.replyInputRevision===submittedRevision&&!result.hasMore&&result.nextCursor>=current.outputCursor){
        return {...result,state:'completed',completed:true,partial:false,observationFinished:true};
      }
      if(current.state!=='running')return {...result,state:'unknown',observationFinished:true};
      // The existing menu may need a reply without printing fresh PTY output.
      const previousQuestion=questionRoom,previousAgent=inspectedAgent;
      const question=await pendingQuestion(id,sessionId).catch(error=>{
        if(error instanceof VoiceWorkroomQuestionBlocked)return null;
        throw error;
      });
      if(originalTurn().inputRevision!==submittedRevision)return {state:'unknown',completed:false,observationFinished:true,output:''};
      if(!question||questionRoom!==previousQuestion||inspectedAgent!==previousAgent)return result;
      questionRoom=question;
      return {...result,awaitingAnswer:true as const,question:question.text};
    }};
  };
  const review=target.kind==='workroom'?async(_text:string)=>reviewWorkroom(target.targetId,directSessionId!):undefined;
  let delegate:null|{targetId:string;label:string;fingerprint:string;sessionId:string;agent:AiTerminalCoreAgent}=null;
  /** The partner whose workroom CLI ended (a wrong trust answer, /exit): the dock falls back to the 총괄. */
  let endedPartner:null|{label:string;exitCode:number|null;told:boolean}=null;
  const delegateAlive=()=>{
    if(!delegate||retuning.has(delegate.sessionId))return;let state:{state:string;exitCode?:number|null}|null=null;
    try{state=deps.terminal.inspectSession(delegate.sessionId,delegate.targetId);}catch{state=null;}
    if(state?.state==='running')return;
    endedPartner={label:delegate.label+' · '+(VOICE_AGENT_NAMES[delegate.agent]??delegate.agent),exitCode:state?.exitCode??null,told:false};delegate=null;
  };
  /** The OPS workroom the last OPS draft aims at, so its trust/approval question can be answered by voice too. */
  let opsWorkroom:null|{id:string;sessionId:string}=null;
  const currentDelegate=async()=>{
    if(!delegate)throw Error('먼저 프로젝트 담당자를 연결하세요.');
    await validate();authorize(delegate.targetId);const current=await deps.target(delegate.targetId);
    const session=deps.terminal.inspectSession(delegate.sessionId,delegate.targetId);
    if(current.fingerprint!==delegate.fingerprint||session.state!=='running')throw Error('연결한 프로젝트 담당자 워크룸이 변경되거나 종료되었습니다. 다시 연결하세요.');
    return {...delegate,session};
  };
  // OPS default AI: the OPS workroom already running (any AI) → the AI this device last opened OPS with → codex.
  const reviewOps=ops?async(agent?:AiTerminalAgent)=>{
    if(!ops.projectId)throw Error('OPS 채팅을 사용하려면 등록된 Control 운영 프로젝트를 연결하세요.');
    const id=ops.projectId;authorize(id);await deps.target(id);
    const requested=agent===undefined?undefined:voiceAgent(agent);
    const saved=deps.opsAgent?.(),remembered=saved&&aiTerminalCoreAgent(saved)?saved:'codex';
    try{
      const {session,reused}=await ensureWorkroom(id,requested,()=>remembered,crypto.randomUUID());opsWorkroom={id,sessionId:session.id};
      return {...await reviewWorkroom(id,session.id),reused};
    }catch(error){
      // The remembered AI is also recorded when OPS was opened in a desktop app, so its CLI may be
      // missing here. Only that remembered choice falls back to codex; an AI the person named is
      // never swapped silently, and the result says which AI could not start.
      if(requested!==undefined||remembered==='codex')throw error;
      const {session,reused}=await ensureWorkroom(id,undefined,()=>'codex',crypto.randomUUID());opsWorkroom={id,sessionId:session.id};
      return {...await reviewWorkroom(id,session.id),reused,...(session.agent==='codex'?{fallbackFrom:remembered}:{})};
    }
  }:undefined;
  const effortLevels=['auto',...WORKROOM_EFFORT_CHOICE_LEVELS] as const;
  const externalEffort=async(ref:unknown)=>{
    const {row,grant,active}=await checkedAgent(ref);
    if(row.kind!=='external'||row.surface!=='desktop-app')return null;
    const host=deps.agents?.();
    if(desktopConfigurationReadable(row,host)){
      const configured=await host?.desktopSessionConfiguration?.(agentOwner,row.ref,grant,active);
      await validate();
      if(!active())throw Error('모델·에포트를 확인할 외부 대화가 바뀌었습니다.');
      const app=row.agent==='claude'?'Claude Code · ':row.agent==='hermes'?'Hermes · ':'';
      return configured?{kind:'read-only' as const,label:`${spoken(row.project)} · ${app}${spoken(configured.title)}`,
        view:{model:spoken(configured.model),current:configured.current,choices:[]}}:null;
    }
    const identify=host?.codexEffortTarget;
    if(!deps.desktopEffort||!identify||!nativeCodexEffortAvailable(row,host))return null;
    const conversation=await identify(agentOwner,row.ref,grant,active);
    const view=await deps.desktopEffort.status(conversation.title,conversation.sessionId);
    await validate();if(!conversation.active())throw Error('에포트를 확인할 외부 대화가 변경되었습니다.');
    return {kind:'control' as const,conversation,view,label:`${row.project} · Codex · ${spoken(conversation.title)}`,refresh:()=>identify(agentOwner,row.ref,grant,active)};
  };
  const workroomEffort=async(ref:unknown)=>{
    await validate();
    let projectId:string,sessionId:string,active=()=>a.active();
    if(ref!==undefined){
      const selected=await checkedAgent(ref);
      if(selected.row.kind!=='workroom')return null;
      projectId=selected.row.projectId;sessionId=selected.row.ref;active=selected.active;
    }else if(target.kind==='workroom'){
      projectId=target.targetId;sessionId=directSessionId!;
    }else if(delegate){
      const selected=await currentDelegate();projectId=selected.targetId;sessionId=selected.sessionId;
      const revision=devContext(projectId);
      active=()=>a.active()&&delegate?.sessionId===sessionId&&devContextActive(projectId,revision);
    }else throw Error('목록에서 바꿀 에이전트 대화를 먼저 확인하세요.');
    if(deps.canManageWorkroomEffort?.(sessionId)===false)throw Error('아젠투지의 내부 에포트 도우미는 여기서 변경할 수 없습니다.');
    const bound=await deps.target(projectId);
    const view=await deps.terminal.effortChoice(sessionId,projectId);
    await validate();if(!active())throw Error('에포트를 확인할 워크룸 연결이 변경되었습니다.');
    return {projectId,sessionId,bound,view,active,label:`${bound.label} · ${VOICE_AGENT_NAMES[view.agent]??view.agent}`};
  };
  const reviewAgentEffort=async(ref:unknown,value:unknown):Promise<VoiceEffortReview>=>{
    const level=value as WorkroomEffortChoiceLevel;
    if(!effortLevels.includes(level))throw Error('제시된 에포트 선택지를 사용하세요.');
    const target=await workroomEffort(ref);
    if(!target){
      const external=await externalEffort(ref);
      const level=value as LiveDesktopEffortLevel;
      if(external?.kind!=='control'||!deps.desktopEffort||!external.view.choices.includes(level))throw Error('이 외부 앱에서 해당 에포트 선택을 확인할 수 없습니다.');
      const {conversation,view,label}=external;
      return {label,text:`${view.model} · ${view.current} (최근 실행) → ${level}`,apply:async(requestId,live)=>{
        await validate();
        const fresh=await external.refresh();
        if(fresh.sessionId!==conversation.sessionId||fresh.title!==conversation.title||!live())throw Error('에포트를 적용할 원래 Codex 대화가 바뀌었습니다.');
        const read=await deps.desktopEffort!.queue(agentOwner,fresh.title,fresh.sessionId,requestId,level,()=>live()&&fresh.active());
        return {notice:`${label} · Control에 ${level} 변경을 접수했습니다. 적용 확인을 기다립니다.`,read};
      }};
    }
    const {view,label,bound,projectId,sessionId,active}=target;
    if(!view.choices.includes(level))throw Error(view.unsupportedText??`이 워크룸에서 선택 가능한 에포트는 ${view.choices.join(', ')||'없음'}입니다.`);
    const description=level==='auto'?'이 대화의 고정 에포트를 해제합니다.':`${view.model??'현재 모델'} · ${view.current??(view.currentFrom==='unknown'?workroomEffortCurrentLabel(view):'현재 에포트 미확인')} → ${level}`;
    return {label,text:description,apply:async(requestId,live)=>{
      await validate();
      if(!active()||!live()||(await deps.target(projectId)).fingerprint!==bound.fingerprint)throw Error('에포트를 적용할 워크룸 연결 또는 권한이 변경되었습니다.');
      const result=await deps.terminal.chooseEffort({sessionId,targetId:projectId,level,binding:view.binding,requestId,active:()=>active()&&live()});
      const notice=result.outcome==='applied'?`${label} · ${description} · CLI 화면에서 확인 · 다음 요청부터 적용`
        :result.outcome==='held'?`${label} · ${level} 고정 · 기존 선택과 동일`
        :`${label} · ${result.outcome==='released'?'고정 에포트를 해제했습니다.':'해제할 고정 에포트가 없습니다.'}`;
      return {notice};
    }};
  };
  const tools:VoiceTool[]=ops?[
    ...(remoteOps?[
      {name:'list_ops_devices',description:'다른 기기의 OPS에 작업을 맡기기 전에 상대 기기의 endpointId와 requestAvailability를 확인합니다. devices는 상대 기기 목록이며 현재 연결된 Mac의 호칭은 localMac에서 확인합니다. unsupported면 reason을 알리고 초안을 만들지 마세요. can-request는 이 목록에서 요청할 수 있다는 뜻으로, 상대가 응답하거나 실행했다는 뜻은 아닙니다. 이름이 모호하면 사용자에게 확인하세요.',parameters:empty},
      {name:'prepare_remote_ops_instruction',description:'목록에서 확인한 상대 기기의 OPS에 맡길 작업 초안. 호출한 AI와 관계없이 상대 기기 설정의 AI가 처리합니다. 사람 확인 후 send_prepared_instruction으로 보내고 실제 결과를 기다립니다.',parameters:parameters({endpointId:text,text})},
      {name:'prepare_room_question',description:'전체방 질문 초안(읽기 전용 요청). to에 기기 짧은 이름(예: ["3호"]·["1호","3호-회사"])을 넣으면 그 기기들에만, 생략하거나 ["모두"]면 물을 수 있는 OPS 모두에게 묻습니다. 기기마다 답이 따로 오며 합치지 않습니다. 사람 확인 후 send_prepared_instruction으로 보냅니다. 작업을 맡길 때는 prepare_remote_ops_instruction을 씁니다.',parameters:parameters({to:{type:'array',items:text,maxItems:8},text},['text'])},
      {name:'read_remote_ops_request',description:'접수한 상대 OPS 작업의 상태와 결과를 원래 requestId로 확인합니다. endpointId는 원래 요청의 값이나 기기 목록에서 확인한 같은 기기의 현재 값을 사용합니다. 조회는 작업을 다시 시작하지 않습니다.',parameters:parameters({endpointId:text,requestId:text})},
    ]:[]),
    {name:'list_projects',description:'허용된 등록 프로젝트·워크트리를 한 번에 최대 40개씩 봅니다. query로 이름·별명을 검색하고(대소문자·공백 무시), nextOffset이 있으면 offset으로 이어 봅니다. total이 전체 개수입니다.',parameters:parameters({query:text,offset:position},[])},
    {name:'resolve_target_alias',description:'음성·채팅 공통 호칭을 현재 OPS, DEV 프로젝트 또는 이름이 지정된 프로젝트로 확정합니다. alias에는 동사 없이 이름(필요하면 담당자)만 넣습니다. resolved:false이면 candidates에서 발음이 같은 정확한 이름(예: 바이브2 → vibe2)으로 다시 호출하고, 확실하지 않으면 사용자에게 확인합니다. 호칭만으로 작업을 실행하지 않습니다.',parameters:parameters({alias:text})},
    {name:'connect_project_delegate',description:'확정한 프로젝트의 워크룸 담당자에게 전환합니다. 외부 세션과 워크룸이 함께 보이면 기존 워크룸의 정확한 sessionId를 선택해야 합니다. agent를 주면 그 AI의 워크룸을 찾습니다. 기존 담당 대화가 없을 때만 새 워크룸을 엽니다.',parameters:parameters({targetId:text,agent:agentField,sessionId:text},['targetId'])},
    {name:'return_to_ops',description:'프로젝트 담당자 연결을 해제하고 AgentsToZ OPS 총괄 대화로 돌아갑니다.',parameters:empty},
    {name:'delegate_status',description:'현재 연결된 총괄 또는 프로젝트 담당자 상태를 확인합니다.',parameters:empty},
    {name:'read_delegate_workroom',description:'현재 프로젝트 담당자 워크룸의 최신 출력과 답을 기다리는 질문을 읽습니다.',parameters:parameters({after:position},[])},
    {name:'recall_project_memory',description:'현재 연결된 프로젝트 담당자의 장기기억만 검색합니다.',parameters:parameters({query:text})},
    {name:'prepare_delegate_instruction',description:'현재 연결된 프로젝트 담당자에게 보낼 지시 초안을 만듭니다. 사람 확인 전에는 보내지 않습니다. 초안은 사용자가 말한 언어 그대로(번역 금지).',parameters:parameters({text})},
    {name:'prepare_ops_instruction',description:'새 프로젝트 생성, 앱·폴더·대시보드 열기 등 AgentsToZ 앱 MCP 운영 기능을 수행할 최종 지시를 Control OPS 워크룸에 넘깁니다. 사람 확인 전에는 보내지 않습니다. 초안은 사용자가 말한 언어 그대로(번역 금지). agent를 주면 그 AI의 OPS 워크룸(없으면 새로 열기, 안티그래비티=agy), 생략하면 실행 중인 OPS 워크룸을 씁니다.',parameters:parameters({text,agent:agentField},['text'])},
    {name:'recall_ops',description:'현재 OPS 운영 기억에서 필요한 내용 회상.',parameters:parameters({query:text})},
    {name:'read_workroom',description:'목록에서 확인한 워크룸 출력을 읽습니다. 출력은 작업 완료 증명이 아닙니다.',parameters:parameters({targetId:text,sessionId:text,after:position},['targetId','sessionId'])},
    {name:'list_workrooms',description:'선택한 등록 대상의 기존 워크룸 목록.',parameters:parameters({targetId:text})},
    ...(deps.agents?[
      {name:'list_project_agents',description:'현재 Mac(localMac에 표시된 호칭)의 허용된 프로젝트에서 관찰한 에이전트 목록입니다. 외부 앱을 찾을 때는 kind="external"을 지정하세요. orcaChats는 Orca의 Claude·Codex 채팅 관찰이며, 화면 열기나 후속 지시용 ref를 발급하지 않습니다. targetId를 생략하면 기기 전체의 관찰 범위입니다.',parameters:parameters({targetId:text,kind:{type:'string',enum:['all','external']}},[])},
      {name:'read_project_agent_screen',description:'list_project_agents에서 확인한 ref의 원래 화면을 읽습니다. 워크룸 질문에는 answer_workroom_prompt를 사용하세요. 연결된 원격 Paseo에서 질문이 없으면 같은 대화의 최근 응답을 확인합니다. orcaQuestion과 paseoQuestion에 답할 때는 사용자가 선택한 번호와 같은 ref 및 questionRef를 해당 답변 도구에 전달하세요.',parameters:parameters({ref:text})},
      {name:'open_project_agent',description:'사용자가 이어 열라고 요청한 외부 대화의 창을 현재 Mac에 엽니다. list_project_agents의 ref 하나를 사용하세요. 창을 정확히 찾을 수 없으면 앱을 열거나 현재 Mac 화면을 안내합니다. 입력 전송이나 새 세션 시작은 없습니다.',parameters:parameters({ref:text})},
    ]:[]),
    ...(deps.agents?.().paseoQuestion?[{name:'answer_project_paseo_question',
      description:'개별 화면에서 읽은 Paseo의 각 질문에 사용자가 고른 번호를 순서대로 전달합니다. read_project_agent_screen이 반환한 같은 ref와 questionRef를 사용하세요.',
      parameters:parameters({ref:text,questionRef:text,selections:{type:'array',minItems:1,maxItems:4,items:{type:'integer',minimum:1,maximum:8}}})}]:[]),
    ...(deps.agents?.().orcaQuestion?[{name:'answer_orca_question',
      description:'사용자가 명시적으로 고른 Orca Claude Code 질문의 번호 하나를 답합니다. read_project_agent_screen이 반환한 현재 questionRef와 ref를 사용하세요. 접근 허용, 도구 권한 승인, 자유 텍스트 입력에는 쓰지 않습니다.',
      parameters:parameters({ref:text,questionRef:text,option:{type:'integer',minimum:1,maximum:4}})}]:[]),
    ...(reviewExternal?[{name:'prepare_external_agent_instruction',description:'사용자가 정확히 고른 기존 외부 대화에 보낼 후속 지시 초안. list_project_agents의 ref와 사용자 문장을 사용하세요. 지원되는 원래 대화에만 보낼 수 있습니다.',parameters:parameters({ref:text,text})}]:[]),
    {name:'prepare_workroom_instruction',description:'목록에서 확인한 프로젝트·워크룸에 보낼 초안. 화면에서 사람이 대상과 입력 준비를 확인한 뒤 보냅니다. 초안은 사용자가 말한 언어 그대로(번역 금지).',parameters:parameters({targetId:text,sessionId:text,text})},
    {name:'start_workroom',description:'등록 대상에 지정한 AI(클로드=claude, 코덱스=codex, 헤르메스 AI=hermes, 안티그래비티=agy)로 새 워크룸을 시작하고 초기 출력을 확인. 권한 우회 없음.',parameters:parameters({targetId:text,agent:agentField})},
    {name:'propose_ops_memory',description:'운영 결정을 기존 OPS 기억 후보로 제출. 공유 OPS 저장 승인은 사람이 합니다.',parameters:parameters({title:text,body:text,evidence:text})},
    {name:'answer_workroom_prompt',description:'현재 연결된 프로젝트 담당자 워크룸(담당자가 없으면 OPS 지시 초안의 OPS 워크룸)이 띄운 질문(폴더 신뢰·승인·메뉴·y/n)에 키를 누릅니다. 사용자가 어떤 답을 누르라고 말했을 때만 쓰고, 요청하지 않은 권한 승인은 하지 마세요. enter는 ❯로 강조된 항목을 고릅니다: 화면에서 강조된 항목을 먼저 확인하고, 사용자가 원하는 항목이 아니면 up/down으로 옮긴 뒤 enter(예: 강조가 「No, exit」인데 신뢰하라면 ["down","enter"]). 숫자 키는 현재 화면에 번호가 표시된 항목에만 씁니다. 질문 대상이 바뀌거나 화면이 닫혔으면 새 선택지를 확인하세요. 워크룸을 종료시키는 항목(exit)은 누르지 않습니다. Antigravity의 컨텍스트 사용량 화면에는 사용자가 닫기를 요청한 경우에만 esc를 보냅니다. 예: 「1번」=["1"], 「엔터」=["enter"]. 에이전트 목록의 개별 화면에서 질문을 확인했다면 그 화면의 ref를 전달하세요.',parameters:parameters({ref:text,keys:{type:'array',items:{type:'string',enum:[...WORKROOM_KEY_NAMES]},minItems:1,maxItems:6}},['keys'])},
  ]:[
    {name:'read_workroom',description:'현재 프로젝트와 작업 상태 질문에 반드시 사용하세요. after 생략 시 최신 출력, 지정 시 해당 위치 이후 출력. 출력만으로 완료를 단정하지 마세요.',parameters:parameters({after:position},[])},
    {name:'recall_project_memory',description:'현재 연결된 프로젝트의 장기기억에서 결정·제약·과거 교훈을 검색합니다. 다른 프로젝트 기억은 조회하지 않습니다.',parameters:parameters({query:text})},
    {name:'answer_workroom_prompt',description:'이 워크룸이 띄운 질문(폴더 신뢰·승인·메뉴·y/n)에 키를 누릅니다. 사용자가 어떤 답을 누르라고 말했을 때만 쓰세요. enter는 ❯로 강조된 항목을 고릅니다. 원하는 항목이 강조돼 있지 않으면 up/down으로 옮긴 뒤 enter를 누르고, 숫자 키는 현재 화면에 번호가 표시된 항목에만 씁니다. 질문 대상이 바뀌거나 화면이 닫혔으면 새 선택지를 확인하세요. 워크룸을 종료시키는 항목(exit)은 누르지 않습니다. Antigravity의 컨텍스트 사용량 화면에는 사용자가 닫기를 요청한 경우에만 esc를 보냅니다.',parameters:parameters({keys:{type:'array',items:{type:'string',enum:[...WORKROOM_KEY_NAMES]},minItems:1,maxItems:6}})},
  ];
  tools.push(
    {name:'read_agent_effort',description:'선택한 기존 에이전트 대화의 확인된 모델, 현재 에포트와 선택지를 봅니다. OPS의 다른 대화는 list_project_agents의 ref를 사용합니다. 현재 연결된 워크룸은 ref를 생략할 수 있습니다.',parameters:parameters({ref:text},[])},
    {name:'prepare_agent_effort',description:'사람이 선택한 현재 대화의 에포트 변경을 검토 상태로 표시합니다. read_agent_effort에서 확인한 level을 사용하세요. 화면에서 에포트 적용을 누를 때만 적용하며, 지시 메시지를 보내지 않습니다.',parameters:parameters({ref:text,level:{type:'string',enum:[...effortLevels]}},['level'])},
    {name:'read_agent_effort_receipt',description:'이 라이브가 접수한 가장 최근 외부 앱 에포트 변경의 원래 결과만 조회합니다. 접수와 실제 화면 확인을 구분하세요.',parameters:empty});
  if(ops&&deps.focusProject)tools.push({name:'open_project',description:'resolve_target_alias로 확정한 프로젝트를 AgentsToZ 앱의 프로젝트 화면에 띄웁니다(“<프로젝트> 열어”, “<프로젝트> 보여줘”). 선택과 화면 이동만 하고 워크룸이나 AI는 실행하지 않습니다.',parameters:parameters({targetId:text})});
  if(remotePaseo){
    const route={targetId:text,serverId:text,registrationId:text,workspaceId:text};
    tools.push(
      {name:'list_paseo_workspaces',description:'Paseo에서 새 원격 작업을 명시한 경우 확인된 등록 프로젝트에 연결된 온라인 작업공간을 읽습니다. 대상 기기와 작업공간을 사용자에게 확인하세요.',parameters:parameters({targetId:text})},
      {name:'list_paseo_models',description:'선택한 Paseo 작업공간의 특정 공급자 모델과 에포트를 읽습니다. list_paseo_workspaces가 반환한 원래 ID를 사용하세요.',parameters:parameters({...route,provider:text,query:text},[...Object.keys(route),'provider'])},
      {name:'prepare_paseo_launch',description:'등록된 원격 Paseo 작업 초안입니다. 사용자에게 선택받은 작업공간·공급자와 확인된 모델·에포트 또는 사용자가 허용한 auto를 쓰세요. 새 Codex 작업의 계획 모드를 사용자가 요청했으면 planMode에 true를 넣으세요. 화면의 Paseo 시작 버튼이 실제 실행합니다.',parameters:parameters({...route,provider:text,model:text,effort:text,planMode:{type:'boolean',const:true},text},[...Object.keys(route),'provider','model','text'])},
      {name:'read_paseo_launch_receipt',description:'같은 권한으로 보낸 원격 Paseo 요청의 원래 requestId로 시작 영수증을 확인합니다. Live를 다시 연결한 뒤에도 같은 ID를 사용합니다.',parameters:parameters({requestId:text})},
      {name:'read_paseo_launch_result',description:'같은 권한으로 시작한 원격 Paseo 작업의 결과를 원래 requestId로 읽습니다. 질문과 선택지가 반환되면 사용자에게 그대로 읽어 주세요.',parameters:parameters({requestId:text})},
      {name:'answer_paseo_question',description:'사용자가 질문별 답을 직접 선택한 경우에만 원래 requestId와 questionRef로 보냅니다. selections는 질문 순서대로 앞에서부터 1로 세는 선택지 번호입니다. 권한 승인이나 임의 텍스트를 보내는 도구가 아닙니다.',
        parameters:parameters({requestId:text,questionRef:text,selections:{type:'array',items:{type:'integer',minimum:1,maximum:8},minItems:1,maxItems:4}})});
  }
  if(ops&&deps.serviceUse)tools.push({name:'operate_product',description:'명시적으로 USE/운영 역할을 선택한 제품의 제한된 도구만 호출합니다. request.operation=status는 준비 상태, execute는 허용된 앱 동작, receipt는 같은 요청 ID의 기존 결과 조회입니다. DEV 터미널·셸·소스·개발 기억에 접근하지 않습니다. 도구 초안은 실행하지 않습니다.',parameters:parameters({targetId:text,request:{type:'object'}})});
  if(!ops&&initial?.opsMemoryFingerprint)tools.push(
    {name:'recall_ops',description:'상단 OPS 음성과 동일한 운영 기억을 조회합니다.',parameters:parameters({query:text})},
    {name:'propose_ops_memory',description:'같은 OPS 운영 기억에 결정을 후보로 제출합니다. 공유 기억은 사람이 검토합니다.',parameters:parameters({title:text,body:text,evidence:text})});
  // The voice dock (VOC 2026-09-29): the 총괄 plus the running workrooms a tap can switch to. The OPS
  // project's own workrooms are the 총괄's hands, not someone to talk to directly, so they are left out.
  const partners=ops?async():Promise<VoiceActiveTarget[]>=>{
    await validate();
    const entries=(await allowedTargets()).filter(t=>t.id!==ops.projectId),ids=new Set(entries.map(t=>t.id));
    const listed=ids.size?await deps.terminal.perform({operation:'list',requestId:crypto.randomUUID()},{owner:a.owner,targets:ids,isActive:a.active,deviceConsentActive:a.active}):{sessions:[]};
    const out:VoiceActiveTarget[]=[{kind:'ops',label:'AgentsToZ OPS'}];
    const running=(listed.sessions??[]).filter((s):s is AiTerminalSummary&{agent:AiTerminalCoreAgent}=>s.state==='running'&&ids.has(s.targetId)&&aiTerminalCoreAgent(s.agent));
    // Two workrooms of one project and AI read 「vibe2 #1」「vibe2 #2」 in start order, like the Workroom tabs.
    const ordinal=new Map<string,string>(),groups=new Map<string,AiTerminalSummary[]>();
    for(const s of running){const k=s.targetId+'\u0000'+s.agent;groups.set(k,[...(groups.get(k)??[]),s]);}
    for(const group of groups.values())if(group.length>1)[...group].sort((x,y)=>Date.parse(x.createdAt)-Date.parse(y.createdAt)||x.id.localeCompare(y.id)).forEach((s,i)=>ordinal.set(s.id,` #${i+1}`));
    for(const s of [...running].sort(newestFirst)){
      if(out.length>=VOICE_MAX_PARTNERS)break;
      out.push({kind:'workroom',label:(await deps.target(s.targetId)).label+(ordinal.get(s.id)??''),targetId:s.targetId,sessionId:s.id,agent:s.agent});
    }
    await validate();return out;
  }:undefined;
  /** A tap on the dock: exactly what return_to_ops / connect_project_delegate do, for one chosen workroom. */
  /** ⋯ in the dock: any allowed project (the 총괄's own OPS project is not someone to talk to). */
  const searchProjectsPage=ops?async(wanted?:string,offset=0)=>{
    await validate();
    const page=pageConversationTargets((await allowedTargets()).filter(t=>t.id!==ops.projectId),{query:wanted?.trim()||undefined,offset,limit:VOICE_MAX_PROJECT_CHOICES,present:entry=>({id:entry.id,label:spoken(entry.name)})});
    return {projects:page.projects,total:page.total,nextOffset:page.nextOffset};
  }:undefined;
  const searchProjects=searchProjectsPage?async(wanted?:string):Promise<VoiceProjectChoice[]>=>
    (await searchProjectsPage(wanted)).projects:undefined;
  const switchPartner=ops?async(to:VoicePartner):Promise<VoiceActiveTarget>=>{
    await validate();
    inspectedAgent=null;
    if(to.kind==='ops'){delegate=null;questionRoom=null;return {kind:'ops',label:'AgentsToZ OPS'};}
    if(to.kind==='project'){
      // The same rule as 「<프로젝트> 담당자 불러」: the named AI's running workroom, else any running one, else a new one.
      const id=identifier(to.targetId);authorize(id);if(id===ops.projectId)throw Error('총괄은 「총괄」 버튼으로 고르세요.');
      const bound=await deps.target(id);
      const {session}=await ensureWorkroom(id,to.agent===undefined?undefined:voiceAgent(to.agent),()=>'codex',crypto.randomUUID());
      const confirmed=await deps.target(id);if(confirmed.fingerprint!==bound.fingerprint)throw Error('프로젝트 연결이 변경되었습니다. 다시 시도하세요.');
      questionRoom=null;
      delegate={targetId:id,label:confirmed.label,fingerprint:confirmed.fingerprint,sessionId:session.id,agent:voiceSessionAgent(session.agent)};
      return {kind:'workroom',label:confirmed.label,targetId:id,sessionId:session.id,agent:delegate.agent};
    }
    // A phone names a workroom by its own control id; the session id is the same everywhere, so the
    // workroom is found by session among the allowed projects and its real project id is checked.
    const sessionId=identifier(to.sessionId);identifier(to.targetId);
    const allowed=(await allowedTargets()).map(t=>t.id);
    const listed=allowed.length?await deps.terminal.perform({operation:'list',requestId:crypto.randomUUID()},{owner:a.owner,targets:new Set(allowed),isActive:a.active,deviceConsentActive:a.active}):{sessions:[]};
    const found=(listed.sessions??[]).find(s=>s.id===sessionId&&s.state==='running');
    if(!found)throw Error('실행 중인 워크룸을 선택하세요. 이 음성 연결에 허용된 프로젝트인지도 확인하세요.');
    const id=found.targetId;authorize(id);const bound=await deps.target(id);
    const session=deps.terminal.inspectSession(sessionId,id);
    if(session.state!=='running')throw Error('실행 중인 워크룸을 선택하세요.');
    const confirmed=await deps.target(id);if(confirmed.fingerprint!==bound.fingerprint)throw Error('프로젝트 연결이 변경되었습니다. 다시 시도하세요.');
    questionRoom=null;
    delegate={targetId:id,label:confirmed.label,fingerprint:confirmed.fingerprint,sessionId,agent:voiceSessionAgent(session.agent)};
    return {kind:'workroom',label:confirmed.label,targetId:id,sessionId,agent:delegate.agent};
  }:undefined;
  return {key:ops?'ops:'+ops.fingerprint:'workroom:'+terminal!.id,label:ops?'AgentsToZ OPS':initial!.label+' · '+terminal!.agent,validate,tools,review,reviewOps,reviewWorkroom:ops?reviewWorkroom:undefined,reviewExternal,reviewPaseoLaunch,reviewAgentEffort,partners,switchPartner,searchProjects,searchProjectsPage,
    mentions:ops?async(ids:readonly string[])=>{
      await validate();const out:{id:string;label:string}[]=[];
      for(const value of ids){const ref=identifier(value);authorize(ref);out.push({id:ref,label:(await deps.target(ref)).label});}
      return out;
    }:undefined,
    routeInput:ops?async(value:string,text:string,references:readonly string[]|undefined,requestId:string,active:()=>boolean)=>{
      await validate();const id=identifier(value);authorize(id);
      if(id===ops.projectId)throw Error('총괄에게는 @ 없이 입력하세요.');
      const roleRevision=devContext(id);
      const bound=await deps.target(id);
      const listed=await deps.terminal.perform({operation:'list',requestId:crypto.randomUUID()},sessionAuthority(id));
      const running=(listed.sessions??[]).filter(s=>s.targetId===id&&s.state==='running').sort(newestFirst)[0];
      if(deps.agents&&(await listAgents(id)).rows.some(row=>row.kind==='external'))throw Error('이 프로젝트에 외부 에이전트 대화가 있습니다. 작업 현황에서 이어갈 원래 대화를 선택하세요.');
      if(running){const review=await reviewWorkroom(id,running.id);await review.send(text,requestId,active,references);return {label:bound.label,targetId:id,sessionId:review.sessionId,agent:running.agent,review};}
      // No workroom yet: the words are its first request, never typed into a CLI still showing trust or login.
      const refs=[...new Set(references??[])].filter(ref=>ref!==id);for(const ref of refs){authorize(ref);await deps.target(ref);}
      const canStart=()=>a.active()&&active()&&devContextActive(id,roleRevision)&&(!a.allowedTargets||[id,...refs].every(ref=>a.allowedTargets!.has(ref)));
      if(!canStart())throw Error('음성 연결 또는 프로젝트 권한이 종료되었습니다.');
      const started=await deps.terminal.perform({operation:'start',requestId,targetId:id,agent:'codex',cols:100,rows:28,bypassPermissions:voiceWorkroomBypass(),prompt:voiceText(text),...(refs.length?{references:refs}:{})},
        {...sessionAuthority(id),isActive:canStart,targets:new Set([id,...refs])});
      if(!started.session)throw Error('워크룸을 열지 못했습니다.');
      return {label:bound.label,targetId:id,sessionId:started.session.id,agent:started.session.agent};
    }:undefined,
    takeEndedPartner:()=>{delegateAlive();const ended=endedPartner;endedPartner=null;return ended;},
    activeTarget:():VoiceActiveTarget=>{delegateAlive();return delegate?{kind:'workroom',label:delegate.label,targetId:delegate.targetId,sessionId:delegate.sessionId,agent:delegate.agent}:ops?{kind:'ops',label:'AgentsToZ OPS'}:{kind:'workroom',label:initial!.label,targetId:target.kind==='workroom'?target.targetId:'',sessionId:directSessionId!,agent:voiceSessionAgent(terminal!.agent)};},
    context:async()=>{
      await validate();
      if(target.kind==='workroom')return {kind:'workroom',...await read(target.targetId,directSessionId!),...(initial?.opsMemoryFingerprint?{memoryScope:'same OPS operating memory',operatingMemory:voiceOutput(JSON.stringify(deps.recall('운영 결정 선호 규칙')))}:{})};
      // A compact map, not the inventory: 150 projects made the start context the largest thing the
      // model read. The full list is one list_projects(query) away.
      const [entries,localMac]=await Promise.all([allowedTargets(),readLocalMac()]);
      const mains=entries.filter(t=>t.scope==='main'),names=new Map(entries.map(t=>[t.id,t.name]));
      const brief=(t:ConversationDirectoryEntry)=>({id:t.id,name:spoken(t.name)});
      const listed=entries.length?await deps.terminal.perform({operation:'list',requestId:crypto.randomUUID()},{owner:a.owner,targets:new Set(entries.map(t=>t.id)),isActive:a.active,deviceConsentActive:a.active}):{sessions:[]};
      const visibleWorkrooms=(listed.sessions??[]).filter(s=>s.state==='running'&&names.has(s.targetId)).sort(newestFirst);
      const running=visibleWorkrooms.slice(0,12)
        .map(s=>({targetId:s.targetId,name:spoken(names.get(s.targetId)!),agent:s.agent,sessionId:s.id}));
      await validate();
      return {kind:'ops',project:'AgentsToZ OPS',counts:{projects:mains.length,worktrees:entries.length-mains.length,runningWorkrooms:visibleWorkrooms.length},
        ops:mains.filter(t=>t.role==='ops').slice(0,4).map(brief),dev:mains.filter(t=>t.role==='dev').slice(0,4).map(brief),running,
        ...(localMac?{localMac}:{}),
        hint:'running은 워크룸 일부만 보여 줍니다. '+(deps.agents?'현재 Mac의 워크룸 및 외부 AI 진행 현황은 list_project_agents에서 읽으세요. ':'')
          +'프로젝트를 찾을 때는 list_projects(query) 또는 resolve_target_alias를 사용하세요.',
        partial:true,observedAt:new Date().toISOString()};
    },
    ...(opsVoiceScope?{
      readOwnedOpsReceipt:async(requestId:string)=>voiceOpsReceipt(await loadPeerReceipt(undefined,requestId)),
      ...(remoteOps?.latestVoiceRequestId?{recoverOwnedOpsRequest:async()=>{
        await validate();
        const requestId=await remoteOps.latestVoiceRequestId!(opsVoiceScope);
        await validate();
        return requestId;
      }}:{}),
      ...(remoteOps?.hasVoiceReceipt?{hasOwnedOpsReceipt:async(requestId:string)=>{
        await validate();
        const exists=await remoteOps.hasVoiceReceipt!(requestId,opsVoiceScope);
        await validate();
        return exists;
      }}:{}),
    }:{}),
    reviewRemoteOps:remoteOps?async(endpointId:string)=>{
      await validate();const endpoint=opsRequestId(endpointId);
      const devices=await remoteOps.devices(),device=devices.devices.find(d=>d.endpointId===endpoint&&d.kind!=='project');
      await validate();
      if(!device)throw Error('현재 기기 목록에서 상대 기기를 확인하세요.');
      const displayName=spoken(device.displayName);
      const unavailable=opsReceiverNotMac({displayName,platform:communityDevicePlatform(device.platform),opsReceiveReady:device.opsReceiveReady});
      if(unavailable)throw unavailable;
      const requestId=crypto.randomUUID();
      return {label:`${displayName} · OPS`,remoteRequest:{endpointId:endpoint,requestId},
        send:async(text:string,_id:string,active:()=>boolean)=>{
          await validate();if(!active())throw Error('음성 지시 권한이 종료되었습니다.');
          if(sentPeerRequests.has(requestId))throw Error('같은 요청의 접수 결과를 확인하세요.');
          // Keep the original route even if the peer received the request and its response was lost.
          sentPeerRequests.set(requestId,endpoint);
          await remoteOps.dispatch({operation:'submit',endpointId:endpoint,requestId,text},()=>active()&&a.active(),opsVoiceScope);
        },
        observe:()=>readPeerReceipt(endpoint,requestId)};
    }:undefined,
    reviewRoomQuestion:ops&&deps.remoteOps&&a.owner==='local'?async(to:readonly string[])=>{
      await validate();
      // The same router as the 전체방 composer (P2): names resolve to current members, a device that cannot receive is
      // refused by name, two matches are never picked silently.
      const devices=withSeats(routerDevicesFromControlList((await deps.remoteOps!.devices()).devices,Date.now()),deps.remoteOps!.seats?.());
      const route=routeRoomPost({text:[...to.map(n=>'@'+n.replace(/^@/,'').replace(/\s+/g,'')),'질문'].join(' '),devices,mode:'ask'});
      if(!route.ok)throw Error(route.message);
      const named=route.all?null:route.targets.map(t=>t.endpointId!),fanoutId=crypto.randomUUID();
      let asked:{endpointId:string;displayName:string}[]=[];
      return {label:`전체방 질문 · ${route.all?'물을 수 있는 OPS 모두':route.targets.map(t=>t.short).join(', ')}`,
        send:async(text:string,_id:string,active:()=>boolean)=>{
          await validate();if(!active())throw Error('음성 지시 권한이 종료되었습니다.');
          const value=await deps.remoteOps!.dispatch({operation:'ask',fanoutId,question:text,...(named?{endpointIds:named}:{})},()=>active()&&a.active());
          asked=Array.isArray(value.devices)?(value.devices as {endpointId:string;displayName:string}[]).map(d=>({endpointId:d.endpointId,displayName:d.displayName})):[];
        },
        observe:async()=>{
          await validate();
          if(!asked.length)return {state:'completed',completed:true,observationFinished:true,fanoutId,output:'물은 기기가 없습니다. 전체방에서 기기별 이유를 확인하세요.'};
          const value=await deps.remoteOps!.dispatch({operation:'ask-wait',fanoutId,endpointIds:asked.map(d=>d.endpointId),timeoutMs:0},a.active);
          const rows=(Array.isArray(value.devices)?value.devices:[]) as {endpointId:string;displayName:string;receipt?:unknown;error?:{message?:string}}[];
          let done=0;
          // Each device answers on its own line; nothing is merged into one answer.
          const lines=rows.map(row=>{
            const name=communityDeviceShortName(row.displayName||asked.find(d=>d.endpointId===row.endpointId)?.displayName||'기기');
            if(!row.receipt){done++;return `${name}: ${row.error?.message??'답을 받지 못했습니다.'}`;}
            const receipt=normalizeOpsReceipt(row.receipt);
            if(['completed','failed','unknown'].includes(receipt.state))done++;
            return `${name}: ${receipt.state==='completed'?receipt.result:OPS_STATE_LABELS[receipt.state]+(receipt.message?` · ${receipt.message}`:'')}`;
          });
          const finished=done===rows.length;
          return {state:finished?'completed':'observing',completed:finished,observationFinished:finished,fanoutId,output:voiceOutputTail(lines.join('\n'),VOICE_READ_OUTPUT)};
        }};
    }:undefined,
    run:async(name,args,requestId)=>{
      await validate();
      if(remotePaseo&&(name==='list_paseo_workspaces'||name==='list_paseo_models')){
        const listing=name==='list_paseo_workspaces';
        fields(args,listing?['targetId']:['targetId','provider','serverId','registrationId','workspaceId','query']);
        const targetId=identifier(args.targetId),{active}=await paseoProject(targetId);
        const request=parsePaseoLaunchRequest(listing?{operation:'list'}:{
          operation:'models',provider:args.provider,serverId:args.serverId,registrationId:args.registrationId,workspaceId:args.workspaceId,
        });
        const result=await remotePaseo(targetId,request,active);
        if(!await active())throw Error('Paseo 작업의 프로젝트 권한이 변경되었습니다.');
        if('models' in result){
          const wanted=args.query===undefined?'':query(args.query).toLowerCase();
          const models=(result.models??[]).filter(model=>`${model.id} ${model.label}`.toLowerCase().includes(wanted));
          return {models:models.slice(0,16),total:models.length};
        }
        const routes='routes' in result?result.routes??[]:[];
        return {routes:routes.slice(0,20),total:routes.length};
      }
      if((name==='read_paseo_launch_receipt'||name==='read_paseo_launch_result')&&remotePaseo){
        fields(args,['requestId']);
        const receiptId=identifier(args.requestId);
        let attempt=paseoAttempts.get(receiptId);
        if(!attempt&&paseoVoiceScope){
          const recovered=deps.recoverPaseoVoiceRoute?.(receiptId,paseoVoiceScope);
          if(recovered){
            if(paseoAttempts.size>=32)throw Error('이 음성 대화의 원격 작업 기록 한도에 도달했습니다.');
            const {active}=await paseoProject(recovered.targetId);
            attempt=paseoAttempts.get(receiptId)??{...recovered,active};
            if(!paseoAttempts.has(receiptId)&&paseoAttempts.size>=32)
              throw Error('이 음성 대화의 원격 작업 기록 한도에 도달했습니다.');
            paseoAttempts.set(receiptId,attempt);
          }
        }
        if(!attempt||!await attempt.active())throw Error('현재 음성 권한으로 보낸 원래 Paseo 요청을 확인하세요.');
        const operation=name==='read_paseo_launch_result'?'result':'receipt';
        const result=await remotePaseo(attempt.targetId,{operation,...attempt.route,requestId:receiptId},attempt.active,paseoVoiceScope);
        if(!await attempt.active()||!('requestId' in result)||result.requestId!==receiptId
          ||result.state==='created'&&(result.serverId!==attempt.route.serverId||result.workspaceId!==attempt.route.workspaceId))
          throw Error('Paseo 영수증과 원래 요청의 대상이 일치하지 않습니다.');
        if(operation==='result'){
          attempt.questionRef=undefined;
          if('questionRef' in result&&typeof result.questionRef==='string'&&'questions' in result&&Array.isArray(result.questions)){
            const questions=(result.questions as {question:string;options:string[]}[])
              .map(({question,options})=>voiceChoiceQuestion({question,options}));
            const reply={...result,questions,output:'output' in result&&typeof result.output==='string'?voiceOutput(result.output):undefined};
            if(!voiceReplyFits(reply))reply.output=undefined;
            if(questions.includes(null)||!voiceReplyFits(reply))
              return {state:'needs-attention',requestId:receiptId,completed:false,message:VOICE_QUESTION_NEEDS_ATTENTION};
            attempt.questionRef=result.questionRef;
            return reply;
          }
        }
        return 'output' in result&&typeof result.output==='string'?{...result,output:voiceOutput(result.output)}:result;
      }
      if(name==='answer_paseo_question'&&remotePaseo){
        fields(args,['requestId','questionRef','selections']);
        const requestId=identifier(args.requestId),attempt=paseoAttempts.get(requestId);
        if(!attempt||!attempt.questionRef||args.questionRef!==attempt.questionRef||!await attempt.active())
          throw Error('이 음성 연결에서 읽은 원래 Paseo 질문을 다시 확인하세요.');
        const request=parsePaseoLaunchRequest({operation:'answer',...attempt.route,requestId,questionRef:args.questionRef,selections:args.selections});
        const answerActive=async()=>attempt.questionRef===args.questionRef&&await attempt.active()&&attempt.questionRef===args.questionRef;
        const result=await remotePaseo(attempt.targetId,request,answerActive,paseoVoiceScope);
        if(!await answerActive()||!('requestId' in result)||result.requestId!==requestId
          ||('serverId' in result&&result.serverId!==attempt.route.serverId)||('workspaceId' in result&&result.workspaceId!==attempt.route.workspaceId))
          throw Error('Paseo 답변 영수증과 원래 요청의 대상이 일치하지 않습니다.');
        return result;
      }
      if(name==='list_ops_devices'&&remoteOps){
        fields(args,[]);
        const [result,localMac]=await Promise.all([remoteOps.devices(),readLocalMac()]);
        await validate();
        const devices=result.devices.filter(device=>device.kind!=='project').slice(0,40).map(device=>{
          const displayName=spoken(device.displayName),platform=communityDevicePlatform(device.platform);
          const refusal=opsReceiverNotMac({displayName,platform,opsReceiveReady:device.opsReceiveReady});
          return {endpointId:device.endpointId,displayName,platform,
            requestAvailability:refusal?'unsupported':platform?'can-request':'os-unconfirmed',
            ...(refusal?{reason:refusal.message}: {})};
        });
        return {...(typeof result.inside==='boolean'?{inside:result.inside}:{}),...(localMac?{localMac}:{}),devices};
      }
      if(name==='read_remote_ops_request'&&remoteOps){
        fields(args,['endpointId','requestId']);
        const endpointId=opsRequestId(args.endpointId),receiptId=opsRequestId(args.requestId);
        if(a.owner==='local')return remoteOps.dispatch({operation:'status',endpointId,requestId:receiptId},a.active);
        return readPeerReceipt(endpointId,receiptId);
      }
      if(name==='list_projects'&&ops){
        fields(args,['query','offset']);
        const wanted=args.query===undefined?undefined:query(args.query),offset=outputPosition(args.offset)??0;
        const page=pageConversationTargets(await allowedTargets(),{query:wanted,offset,present:presentTarget});
        return {total:page.total,offset:page.offset,nextOffset:page.nextOffset,count:page.projects.length,...(wanted?{query:wanted}:{}),projects:page.projects};
      }
      if(name==='resolve_target_alias'&&ops){
        fields(args,['alias']);
        // A miss hands the model the exact names instead of a bare failure: a spoken 「바이브2」 is vibe2,
        // and only the model can make that mapping (then confirm it with the user if unsure).
        const outcome=resolveConversationTarget(query(args.alias),await allowedTargets());
        if(outcome.resolved&&outcome.kind==='project'){
          if(!selectedRoles.has(outcome.projectId)&&selectedRoles.size>=256)throw Error('음성 역할 문맥 한도에 도달했습니다. 새 대화를 시작하세요.');
          const role=outcome.executionRole??'dev';
          if(selectedRoles.get(outcome.projectId)!==role)roleRevisions.set(outcome.projectId,(roleRevisions.get(outcome.projectId)??0)+1);
          selectedRoles.set(outcome.projectId,role);
          if(role==='use'&&delegate?.targetId===outcome.projectId)delegate=null;
        }
        return outcome.resolved?outcome:voiceTargetMiss(outcome);
      }
      if(name==='operate_product'&&ops&&deps.serviceUse){
        fields(args,['targetId','request']);const id=identifier(args.targetId);authorize(id);
        if(selectedRoles.get(id)!=='use')throw Error('먼저 @프로젝트 USE/운영으로 새 역할 문맥을 선택하세요.');
        const request=parseServiceUseRequest(args.request);await validate();
        const revision=roleRevisions.get(id),active=()=>a.active()&&selectedRoles.get(id)==='use'&&roleRevisions.get(id)===revision;
        const result=await deps.serviceUse(id,request,a.owner,active);await validate();
        if(!active())throw Error('USE 역할 문맥이 변경되었습니다. 원래 요청의 영수증을 확인하세요.');
        return result;
      }
      if(name==='connect_project_delegate'&&ops){
        fields(args,['targetId','agent','sessionId']);const id=identifier(args.targetId);authorize(id);devContext(id);const bound=await deps.target(id);
        const requested=args.agent===undefined?undefined:voiceAgent(args.agent);
        const selected=args.sessionId===undefined?null:deps.terminal.inspectSession(identifier(args.sessionId),id);
        if(selected&&(selected.state!=='running'||requested&&selected.agent!==requested))throw Error('확인한 프로젝트의 실행 중인 워크룸을 선택하세요.');
        if(deps.agents&&!selected){
          const {rows}=await listAgents(id),matches=rows.filter(row=>!requested||row.agent===requested);
          const external=matches.some(row=>row.kind==='external');
          if(external||matches.filter(row=>row.kind==='workroom').length>1){
            // The next words may identify a conversation rather than instruct the previous PTY.
            delegate=null;questionRoom=null;inspectedAgent=null;lastKeys=null;
            return {state:external?'external-session-available':'session-selection-required',project:bound.label,agents:matches.map(presentAgent),
              message:'총괄에서 이어갈 기존 대화를 선택하세요. 워크룸은 확인한 ref를 sessionId로 넘기세요. 외부 대화는 control이 live-input이면 지시를 준비하고, screen이면 원래 화면으로 안내하세요.'};
          }
        }
        const {session,reused}=selected?{session:selected,reused:true}:await ensureWorkroom(id,requested,()=>'codex',requestId);
        const confirmed=await deps.target(id);if(confirmed.fingerprint!==bound.fingerprint)throw Error('프로젝트 연결이 변경되었습니다. 다시 시도하세요.');
        questionRoom=null;
        inspectedAgent=null;
        delegate={targetId:id,label:confirmed.label,fingerprint:confirmed.fingerprint,sessionId:session.id,agent:voiceSessionAgent(session.agent)};
        return {state:'delegate-connected',completed:false,agent:session.agent,reused,activeTarget:{kind:'workroom',label:confirmed.label,targetId:id,sessionId:session.id,agent:session.agent},initialOutput:await read(id,session.id,undefined,VOICE_DELEGATE_OUTPUT),
          message:(reused?`${confirmed.label} 프로젝트 담당자(${session.agent}) 워크룸에 연결했습니다.`:`${confirmed.label} 프로젝트 담당자를 ${session.agent} 새 워크룸으로 열었습니다. 로그인·폴더 신뢰 화면이 보이면 사용자에게 확인하세요.`)+' 이제 사용자의 말과 입력은 이 워크룸에 그대로 입력되고, 당신은 관찰된 출력만 요약해 말합니다.'};
      }
      if(name==='open_project'&&ops&&deps.focusProject){
        fields(args,['targetId']);const id=identifier(args.targetId);authorize(id);const bound=await deps.target(id);
        await deps.focusProject(id);
        return {state:'project-opened',completed:true,targetId:id,project:bound.label,message:`AgentsToZ 앱에서 ${bound.label} 프로젝트 화면을 열었습니다. 워크룸이나 AI는 실행하지 않았습니다.`};
      }
      if(name==='return_to_ops'&&ops){fields(args,[]);delegate=null;questionRoom=null;inspectedAgent=null;return {state:'ops-active',completed:true,activeTarget:{kind:'ops',label:'AgentsToZ OPS'},message:'AgentsToZ OPS 총괄로 돌아왔습니다.'};}
      if(name==='delegate_status'&&ops){fields(args,[]);if(!delegate)return {state:'ops-active',activeTarget:{kind:'ops',label:'AgentsToZ OPS'}};const d=await currentDelegate();return {state:'delegate-connected',activeTarget:{kind:'workroom',label:d.label,targetId:d.targetId,sessionId:d.sessionId,agent:d.agent}};}
      if(name==='read_delegate_workroom'&&ops){fields(args,['after']);const d=await currentDelegate();return readWorkroomQuestion(d.targetId,d.sessionId,outputPosition(args.after));}
      if(name==='recall_project_memory'&&ops){fields(args,['query']);const d=await currentDelegate();const result=await deps.projectRecall(d.targetId,query(args.query));await currentDelegate();return result;}
      if(name==='recall_ops'&&(ops||initial?.opsMemoryFingerprint)){fields(args,['query']);return deps.recall(query(args.query));}
      if(name==='recall_project_memory'&&target.kind==='workroom'){fields(args,['query']);await validate();const result=await deps.projectRecall(target.targetId,query(args.query));await validate();return result;}
      if(name==='propose_ops_memory'&&(ops||initial?.opsMemoryFingerprint)){
        fields(args,['title','body','evidence']);
        // Native/SAS human review is not a voice tool. LAN may not promote OPS memory.
        if(a.owner!=='local')throw Error('운영 기억 후보는 Mac OPS에서 제출하세요.');
        return deps.propose({title:query(args.title),body:voiceText(args.body),evidence:voiceText(args.evidence),requestId});
      }
      if(name==='list_project_agents'&&ops&&deps.agents){
        fields(args,['targetId','kind']);
        if(args.kind!==undefined&&args.kind!=='all'&&args.kind!=='external')throw Error('에이전트 목록의 조회 범위를 확인하세요.');
        const [{rows,orca,projectFor},localMac]=await Promise.all([
          listAgents(args.targetId===undefined?undefined:identifier(args.targetId),args.kind,true),readLocalMac(),
        ]);
        await validate();
        const orcaChats=orca?.candidates.flatMap(candidate=>{
          const {agent,targetId,title}=candidate;
          const project=projectFor(targetId);
          if(project===undefined||agent!=='claude'&&agent!=='codex')return [];
          const activity=orca.bindings?.get(candidate.identity)?.state??'unknown';
          return [{targetId,project:spoken(project),agent,title:title?spoken(title):null,activity}];
        })??[];
        const result={partial:true,observedAt:new Date().toISOString(),...(localMac?{localMac}:{}),agents:rows.map(presentAgent),
          ...(orca?{orcaChats:orcaChats.slice(0,8),orcaChatsPartial:!orca.complete||orcaChats.length>8}:{}),
          note:'외부 세션은 등록 프로젝트에 연결된 앱의 최근 관찰입니다. 원래 화면이나 실행 기록에서 현재 작업과 완료 여부를 확인하세요.'};
        while(result.agents.length&&!voiceReplyFits(result))result.agents.pop();
        return result;
      }
      if((name==='read_project_agent_screen'||name==='open_project_agent')&&ops&&deps.agents){
        fields(args,['ref']);const {row,grant,active}=await checkedAgent(args.ref);
        if(name==='open_project_agent'&&row.kind!=='external')
          throw Error('워크룸은 확인한 프로젝트의 기존 워크룸에 연결해 이어갑니다.');
        const {fingerprint}=await deps.target(row.projectId);
        if(!active())throw Error('에이전트 대화 연결이 변경되었습니다.');
        const selection={row,fingerprint,question:null as QuestionReading|null,orcaQuestion:null as OrcaLiveQuestion|null,paseoQuestion:null as LivePaseoQuestion|null};
        inspectedAgent=selection;
        const agents=deps.agents();
        const selectionActive=()=>active()&&inspectedAgent===selection;
        if(name==='open_project_agent'){
          const opened=await agents.open(agentOwner,row.ref,requestId,grant,selectionActive);
          if(!selectionActive())throw Error('에이전트 대화 연결이 변경되었습니다.');
          if(opened.status==='refused')return opened;
          return {state:'navigation-only',agent:presentAgent(row),brought:opened.brought,
            message:opened.brought==='window'?'원래 세션의 창을 Mac에서 열었습니다. 모바일에서는 이 Mac의 화면에서 이어갈 수 있습니다.':opened.brought==='app'?'Mac에서 앱을 열었습니다. 앱에서 원래 대화를 확인하세요.':'이 Mac의 화면에서 원래 대화를 찾아 이어갈 수 있습니다.'};
        }
        const question=row.kind==='workroom'?await pendingQuestion(row.projectId,row.ref):null;
        const external=row.kind==='external'&&row.surface==='orca'&&agents.orcaQuestion
          ?await agents.orcaQuestion(agentOwner,row.ref,grant,selectionActive,{observe:true}):null;
        const orcaQuestion=external&&'screenProof' in external?external:null;
        const paseo=row.kind==='external'&&row.surface==='desktop-app'&&agents.paseoQuestion
          ?await agents.paseoQuestion(agentOwner,row.ref,grant,selectionActive,{observe:true}):null;
        const paseoQuestion=paseo&&'questionRef' in paseo?paseo:null;
        if(!question&&!orcaQuestion&&!paseoQuestion&&row.kind==='external'&&row.surface==='desktop-app'&&agents.paseoReply){
          const reply=await agents.paseoReply(agentOwner,row.ref,grant,selectionActive);
          if(reply){
            if((await deps.target(row.projectId)).fingerprint!==fingerprint||!selectionActive())
              throw Error('에이전트 대화 연결이 변경되었습니다.');
            return {state:reply.state==='completed'?'observed-external-reply':reply.state,agent:presentAgent(row),source:'paseo',
              completed:reply.state==='completed',
              ...(reply.state==='completed'?{latestConversationReply:true,output:voiceOutputTail(reply.output,VOICE_READ_OUTPUT)}:{})};
          }
        }
        const result=question||orcaQuestion||paseoQuestion?null:
          await agents.screen(agentOwner,row.kind==='workroom'?{sessionId:row.ref}:{agentRef:row.ref},grant,selectionActive);
        if((await deps.target(row.projectId)).fingerprint!==fingerprint||!selectionActive())
          throw Error('에이전트 대화 연결이 변경되었습니다.');
        if(result&&result.status!=='text')return result;
        const orcaChoice=orcaQuestion&&voiceChoiceQuestion(orcaQuestion);
        const presentedOrca=orcaChoice&&orcaQuestion&&{questionRef:orcaQuestion.ref,...orcaChoice};
        const presentedPaseo=paseoQuestion&&{questionRef:paseoQuestion.questionRef,questions:paseoQuestion.questions.map(voiceChoiceQuestion)};
        const agent=presentAgent(row);
        const unavailable={state:'needs-attention',agent,completed:false,message:VOICE_QUESTION_NEEDS_ATTENTION};
        if((orcaQuestion&&!presentedOrca)||presentedPaseo?.questions.includes(null))return unavailable;
        const observedAt=result?.capturedAt??new Date().toISOString();
        const lines=question?mobileAgentScreenLines(question.rows).lines:orcaQuestion
          ?[orcaQuestion.question,...orcaQuestion.options.map((option,index)=>`${index+1}. ${option}`)]
          :paseoQuestion?.questions.flatMap(item=>[item.question,...item.options.map((option,index)=>`${index+1}. ${option}`)])??result?.lines??[];
        const reply={state:'observed-screen',agent,observedAt,partial:true,output:voiceOutputTail(lines.join('\n'),VOICE_READ_OUTPUT),
          ...(presentedPaseo?{paseoQuestion:presentedPaseo}:{}),...(presentedOrca?{orcaQuestion:presentedOrca}:{}),
          ...(question?{question:question.text}:{})};
        if((presentedPaseo||presentedOrca)&&!voiceReplyFits(reply)){
          reply.output='';
          if(!voiceReplyFits(reply))return unavailable;
        }
        selection.question=question;
        selection.orcaQuestion=orcaQuestion;
        selection.paseoQuestion=paseoQuestion;
        return reply;
      }
      if(name==='answer_project_paseo_question'&&ops&&deps.agents?.().paseoQuestion){
        fields(args,['ref','questionRef','selections']);
        const selected=inspectedAgent,question=selected?.paseoQuestion,selections=args.selections;
        if(!selected||!question||identifier(args.ref)!==selected.row.ref||identifier(args.questionRef)!==question.questionRef
          ||!Array.isArray(selections)||selections.length!==question.questions.length
          ||!selections.every((value,index)=>Number.isInteger(value)&&value>0&&value<=question.questions[index]!.options.length))
          throw Error('현재 Paseo 질문과 사용자가 고른 답을 다시 확인하세요.');
        const {row,grant,active}=await checkedAgent(selected.row.ref);
        const live=()=>inspectedAgent===selected&&active();
        if(row!==selected.row||(await deps.target(row.projectId)).fingerprint!==selected.fingerprint||!live())
          throw Error('Paseo 대화 연결이 변경되었습니다.');
        const result=await deps.agents().paseoQuestion!(agentOwner,row.ref,grant,live,{questionRef:question.questionRef,selections});
        if(!result||!('state' in result))throw Error('현재 Paseo 질문을 확인하지 못했습니다.');
        return result;
      }
      if(name==='answer_orca_question'&&ops&&deps.agents?.().orcaQuestion){
        fields(args,['ref','questionRef','option']);
        const selected=inspectedAgent,question=selected?.orcaQuestion;
        if(!selected||!question||identifier(args.ref)!==selected.row.ref||identifier(args.questionRef)!==question.ref
          ||typeof args.option!=='number'||!Number.isInteger(args.option)||!question.options[args.option-1])
          throw Error('현재 Orca 질문과 사용자가 고른 답을 다시 확인하세요.');
        const {row,grant,active}=await checkedAgent(selected.row.ref);
        const live=()=>inspectedAgent===selected&&active();
        if(row!==selected.row||(await deps.target(row.projectId)).fingerprint!==selected.fingerprint||!live())
          throw Error('Orca 대화 연결이 변경되었습니다.');
        const result=await deps.agents().orcaQuestion!(agentOwner,row.ref,grant,live,{question,option:args.option});
        if(!result||!('state' in result))throw Error('현재 Orca 질문을 확인하지 못했습니다.');
        if(result.state==='written')return {state:'answered',completed:true};
        return {state:result.state,completed:false,message:result.error};
      }
      if(name==='list_workrooms'&&ops){fields(args,['targetId']);const id=identifier(args.targetId);authorize(id);await deps.target(id);const r=await deps.terminal.perform({operation:'list',requestId},sessionAuthority(id));return r.sessions;}
      if(name==='read_agent_effort'){
        fields(args,['ref']);const target=await workroomEffort(args.ref);
        if(!target){
          const external=await externalEffort(args.ref);
          if(external?.kind==='control')return {label:external.label,...external.view,currentFrom:'last-request'};
          if(external?.kind==='read-only')return {label:external.label,...external.view,currentFrom:'app-session-settings',
            reason:'원래 대화에 저장된 설정입니다. 모델·에포트 자동 변경은 현재 대화에만 적용되는 옵션이 확인될 때 사용할 수 있습니다.'};
          return {state:'unavailable',reason:'이 외부 앱의 모델·에포트 설정을 확인할 수 없습니다.'};
        }
        const {view,label}=target;
        return {label,model:view.model,modelFrom:view.modelFrom,current:view.current,currentFrom:view.currentFrom,choices:view.choices,reason:view.unsupportedText};
      }
      if(name==='start_workroom'&&ops){
        fields(args,['targetId','agent']);const id=identifier(args.targetId);authorize(id);const bound=await deps.target(id);
        if(selectedRoles.get(id)==='use')throw Error('USE 역할은 제한된 앱 운영 도구를 사용하세요.');
        const agent=voiceAgent(args.agent);
        const r=await deps.terminal.perform({operation:'start',requestId,targetId:id,agent,cols:100,rows:28,bypassPermissions:voiceWorkroomBypass()},sessionAuthority(id));
        return {state:'started',completed:false,project:bound.label,session:r.session,initialOutput:r.session?await read(id,r.session.id,0):null,message:'워크룸을 열었습니다. 로그인·폴더 신뢰 화면이 보이면 사용자에게 확인하세요. 이 워크룸 담당자와 이어서 말하려면 connect_project_delegate로 전환하세요. 사용자는 음성 도크의 대화 상대 버튼으로도 바꿀 수 있습니다.'};
      }
      if(name==='answer_workroom_prompt'){
        fields(args,ops?['keys','ref']:['keys']);
        if(ops){
          if(inspectedAgent||args.ref!==undefined){
            const selected=inspectedAgent;
            if(!selected||args.ref!==undefined&&identifier(args.ref)!==selected.row.ref)
              throw Error('답할 에이전트 대화의 원래 화면을 다시 읽으세요.');
            const {row,active}=await checkedAgent(selected.row.ref);
            if(row!==selected.row||inspectedAgent!==selected||!active()||(await deps.target(row.projectId)).fingerprint!==selected.fingerprint)
              throw Error('에이전트 대화 연결이 변경되었습니다. 현재 질문을 다시 읽으세요.');
            if(row.kind!=='workroom')throw Error('이 외부 대화의 옵션은 원래 앱에서 선택하세요.');
            if(!selected.question)throw Error('선택한 워크룸 화면에서 답할 질문을 다시 확인하세요.');
            return pressKeys(row.projectId,row.ref,args.keys,requestId,()=>inspectedAgent===selected&&active(),()=>selected.question);
          }
          const q=questionRoom;
          if(q)return pressKeys(q.id,q.sessionId,args.keys,requestId);
          const partner=delegate;
          if(partner){const d=await currentDelegate();return pressKeys(d.targetId,d.sessionId,args.keys,requestId,()=>delegate===partner);}
          const pending=opsWorkroom;
          if(pending)return pressKeys(pending.id,pending.sessionId,args.keys,requestId,()=>opsWorkroom===pending&&!delegate);
          throw Error('먼저 프로젝트 담당자를 연결하거나 OPS 지시 초안을 만드세요. 총괄 상태에서는 워크룸 키를 누르지 않습니다.');
        }
        if(target.kind==='workroom')return pressKeys(target.targetId,directSessionId!,args.keys,requestId);
      }
      if(name==='read_workroom'&&ops){fields(args,['targetId','sessionId','after']);return readWorkroomQuestion(identifier(args.targetId),identifier(args.sessionId),outputPosition(args.after));}
      if(name==='read_workroom'&&target.kind==='workroom'){fields(args,['after']);return readWorkroomQuestion(target.targetId,directSessionId!,outputPosition(args.after));}
      throw Error('허용되지 않은 음성 도구입니다.');
    }};
}
