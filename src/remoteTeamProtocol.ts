import {GENERIC_AGENT_CLI_LOCAL_ONLY,isGenericAgentCliId} from './genericAgentCli';
import {parseTeamMemberSelection, type TeamMemberSelection} from './teamLaunchOptions';

export const REMOTE_TEAMS_PATH='/api/agent-runtime/remote-teams';
export interface RemoteTeamTarget {deviceId:string;endpointId:string;projectId:string}
export interface RemoteTeamRef {kind:'remote';remoteRef:string;deviceId:string;endpointId:string;generation:string;projectId:string}
export type RemoteTeamMember=Pick<TeamMemberSelection,'agent'|'name'|'model'|'provider'|'effort'|'role'>&{task:string};
type Base={kind:'team';version:1;targetDeviceId:string};
export interface RemoteTeamSourceCheck {projectId:string;baseCommit:string}
export const REMOTE_TEAM_SOURCE_UNAVAILABLE='받는 기기에서 허용 프로젝트의 Git 상태를 읽지 못했습니다. 해당 기기에서 프로젝트를 확인하세요.';
export const REMOTE_TEAM_SOURCE_BUSY='받는 기기에서 Git 상태를 확인 중입니다. 잠시 뒤 다시 확인하세요.';
export type RemoteTeamRequest=Base&(
  |{op:'projects';requireBaseBinding?:true}
  |({op:'check-source'} & RemoteTeamSourceCheck)
  |{op:'create';requestId:string;projectId:string;title:string;goal:string;member:RemoteTeamMember;baseCommit?:string}
  |{op:'status';ref:RemoteTeamRef;includeAttention?:true}
  |{op:'instruct';requestId:string;ref:RemoteTeamRef;text:string}
  |{op:'cancel';requestId:string;ref:RemoteTeamRef}
  |{op:'receipt';requestId:string}
);
export type RemoteTeamSourceRefusal='source-mismatch'|'source-dirty';
export interface RemoteTeamStatus {ref:RemoteTeamRef;state:'starting'|'working'|'reported'|'blocked'|'failed'|'exited'|'unknown'|'closed';delivery:'verified'|'unknown'|'not-sent';awaitingLocalInput?:true;sourceRefusal?:RemoteTeamSourceRefusal;report?:{status:'done'|'blocked';summary:string;provenance:'member'|'manual';at:string}}
export type RemoteTeamResponse={outcome:'projects';projects:{projectId:string;name:string}[];baseBinding?:true}
  |{outcome:'source';baseMatches:boolean;clean:boolean}
  |{outcome:'settled';status:RemoteTeamStatus}
  |{outcome:'instructed';delivery:'verified'|'unknown'|'not-sent'}
  |{outcome:'cancelled';closed:'closed'|'not-running'|'unknown'}
  |{outcome:'unknown';ref?:RemoteTeamRef}
  |{outcome:'missing'};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const GIT_COMMIT=/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export function parseRemoteTeamBaseCommit(value:unknown):string{
  if(typeof value!=='string'||!GIT_COMMIT.test(value))return fail();
  return value;
}
function fail():never{throw Error('원격 Teams 요청 형식을 확인하세요.');}
export function remoteTeamObject(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))return fail();return value as Record<string,unknown>;}
export function remoteTeamExact(value:Record<string,unknown>,keys:readonly string[]):void{if(Object.keys(value).length!==keys.length||keys.some(key=>!Object.hasOwn(value,key)))fail();}
const identifier=(value:unknown,uuid=false):string=>typeof value==='string'&&(uuid?UUID:ID).test(value)?value:fail();
const text=(value:unknown,max:number):string=>typeof value==='string'&&value.trim()&&new TextEncoder().encode(value).length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)?value:fail();
export function parseRemoteTeamSourceCheck(value:unknown): RemoteTeamSourceCheck {
  const v=remoteTeamObject(value);
  remoteTeamExact(v,['projectId','baseCommit']);
  return {projectId:identifier(v.projectId),baseCommit:parseRemoteTeamBaseCommit(v.baseCommit)};
}
export function parseRemoteTeamTarget(value:unknown):RemoteTeamTarget{const v=remoteTeamObject(value);remoteTeamExact(v,['deviceId','endpointId','projectId']);return{deviceId:identifier(v.deviceId,true),endpointId:identifier(v.endpointId,true),projectId:identifier(v.projectId)};}
export function parseRemoteTeamRef(value:unknown):RemoteTeamRef{const v=remoteTeamObject(value);remoteTeamExact(v,['kind','remoteRef','deviceId','endpointId','generation','projectId']);if(v.kind!=='remote')fail();return{kind:'remote',remoteRef:identifier(v.remoteRef,true),generation:identifier(v.generation,true),...parseRemoteTeamTarget({deviceId:v.deviceId,endpointId:v.endpointId,projectId:v.projectId})};}
export function parseRemoteTeamMember(value:unknown):RemoteTeamMember{
  const v=remoteTeamObject(value),allowed=['agent','task','name','model','provider','effort','role'];
  if(Object.keys(v).some(k=>!allowed.includes(k)))fail();
  if(isGenericAgentCliId(v.agent))throw Error(GENERIC_AGENT_CLI_LOCAL_ONLY);
  // Reuse the local model/effort/agent contract. No account, bypass, attached session, external surface or recursive delegation.
  if(v.model==='auto')fail();
  const member=parseTeamMemberSelection({...v,surface:'internal'});
  return {agent:member.agent,task:text(member.task,4000),...(member.name?{name:member.name}:{}),...(member.model?{model:member.model}:{}),...(member.provider?{provider:member.provider}:{}),...(member.effort?{effort:member.effort}:{}),...(member.role?{role:member.role}:{})};
}
export function parseTeamMemberWithRemote(value:unknown,index=0):TeamMemberSelection&{remote?:RemoteTeamTarget}{
  const raw=remoteTeamObject(value);if(!Object.hasOwn(raw,'remote'))return parseTeamMemberSelection(raw,index);
  const {remote,...local}=raw,target=parseRemoteTeamTarget(remote);
  // A generic agent CLI (src/genericAgentCli.ts) runs on this Mac only: another Mac is never asked to start one.
  if(isGenericAgentCliId(local.agent))throw Error(GENERIC_AGENT_CLI_LOCAL_ONLY);
  if(local.sessionId!==undefined||local.accountId!==undefined||local.bypassPermissions!==undefined||local.launchOptions!==undefined||local.computerUseApprovals!==undefined||local.surface!=='internal')throw Error('원격 팀원은 받는 기기의 새 워크룸에서 시작합니다.');
  // 「모델 자동」 is resolved by the Mac that starts the member; a receiver from before it would pass the word as a model name.
  if(local.model==='auto')throw Error('원격 팀원에는 모델 자동(auto)을 아직 쓰지 않습니다. 모델을 고르거나 비우세요(받는 기기의 CLI 기본 모델).');
  return{...parseTeamMemberSelection(local,index),remote:target};
}
export function parseRemoteTeamRequest(value:unknown):RemoteTeamRequest{
  const v=remoteTeamObject(value);if(v.kind!=='team'||v.version!==1)fail();const base={kind:'team' as const,version:1 as const,targetDeviceId:identifier(v.targetDeviceId,true)};
  switch(v.op){
    case 'projects': {
      const requireBaseBinding=Object.hasOwn(v,'requireBaseBinding');
      remoteTeamExact(v,['kind','version','targetDeviceId','op',...(requireBaseBinding?['requireBaseBinding']:[])]);
      if(requireBaseBinding&&v.requireBaseBinding!==true)fail();
      return {...base,op:'projects',...(requireBaseBinding?{requireBaseBinding:true as const}:{})};
    }
    case 'check-source':
      remoteTeamExact(v,['kind','version','targetDeviceId','op','projectId','baseCommit']);
      return {...base, op:'check-source', ...parseRemoteTeamSourceCheck({projectId:v.projectId,baseCommit:v.baseCommit})};
    case 'create': {
      const pinned=Object.hasOwn(v,'baseCommit');
      remoteTeamExact(v,['kind','version','targetDeviceId','op','requestId','projectId','title','goal','member',...(pinned?['baseCommit']:[])]);
      return {...base,op:'create',requestId:identifier(v.requestId),projectId:identifier(v.projectId),title:text(v.title,240),
        goal:text(v.goal,6000),member:parseRemoteTeamMember(v.member),...(pinned?{baseCommit:parseRemoteTeamBaseCommit(v.baseCommit)}:{})};
    }
    case 'status':{
      const includesAttention=Object.hasOwn(v,'includeAttention');
      remoteTeamExact(v,includesAttention?['kind','version','targetDeviceId','op','ref','includeAttention']:['kind','version','targetDeviceId','op','ref']);
      if(includesAttention&&v.includeAttention!==true)fail();
      return{...base,op:'status',ref:parseRemoteTeamRef(v.ref),...(includesAttention?{includeAttention:true as const}:{})};
    }
    case 'instruct':remoteTeamExact(v,['kind','version','targetDeviceId','op','requestId','ref','text']);return{...base,op:'instruct',requestId:identifier(v.requestId),ref:parseRemoteTeamRef(v.ref),text:text(v.text,4000)};
    case 'cancel':remoteTeamExact(v,['kind','version','targetDeviceId','op','requestId','ref']);return{...base,op:'cancel',requestId:identifier(v.requestId),ref:parseRemoteTeamRef(v.ref)};
    case 'receipt':remoteTeamExact(v,['kind','version','targetDeviceId','op','requestId']);return{...base,op:'receipt',requestId:identifier(v.requestId)};
    default:return fail();
  }
}
export function parseRemoteTeamResponse(value:unknown):RemoteTeamResponse{
  const v=remoteTeamObject(value);
  switch(v.outcome){
    case 'source':
      remoteTeamExact(v,['outcome','baseMatches','clean']);
      if(typeof v.baseMatches!=='boolean'||typeof v.clean!=='boolean')return fail();
      return {outcome:'source',baseMatches:v.baseMatches,clean:v.clean};
    case 'missing':remoteTeamExact(v,['outcome']);return{outcome:'missing'};
    case 'unknown':remoteTeamExact(v,Object.hasOwn(v,'ref')?['outcome','ref']:['outcome']);return{outcome:'unknown',...(Object.hasOwn(v,'ref')?{ref:parseRemoteTeamRef(v.ref)}:{})};
    case 'projects':{
      const baseBinding=Object.hasOwn(v,'baseBinding');
      remoteTeamExact(v,['outcome','projects',...(baseBinding?['baseBinding']:[])]);
      if(baseBinding&&v.baseBinding!==true||!Array.isArray(v.projects)||v.projects.length>200)fail();
      const projects=v.projects.map(raw=>{const p=remoteTeamObject(raw);remoteTeamExact(p,['projectId','name']);return{projectId:identifier(p.projectId),name:text(p.name,240)};});if(new Set(projects.map(p=>p.projectId)).size!==projects.length)fail();return{outcome:'projects',projects,...(baseBinding?{baseBinding:true as const}:{})};
    }
    case 'instructed':remoteTeamExact(v,['outcome','delivery']);if(v.delivery!=='verified'&&v.delivery!=='unknown'&&v.delivery!=='not-sent')fail();return{outcome:'instructed',delivery:v.delivery};
    case 'cancelled':remoteTeamExact(v,['outcome','closed']);if(v.closed!=='closed'&&v.closed!=='not-running'&&v.closed!=='unknown')fail();return{outcome:'cancelled',closed:v.closed};
    case 'settled':{
      remoteTeamExact(v,['outcome','status']);const s=remoteTeamObject(v.status);
      const attention=Object.hasOwn(s,'awaitingLocalInput');
      const sourceRefusal=s.sourceRefusal;
      const hasRefusal=Object.hasOwn(s,'sourceRefusal');
      remoteTeamExact(s,['ref','state','delivery',...(Object.hasOwn(s,'report')?['report']:[]),...(attention?['awaitingLocalInput']:[]),...(hasRefusal?['sourceRefusal']:[])]);
      if(hasRefusal&&((sourceRefusal!=='source-mismatch'&&sourceRefusal!=='source-dirty')||s.state!=='failed'||s.delivery!=='not-sent'||Object.hasOwn(s,'report')))fail();
      if(!['starting','working','reported','blocked','failed','exited','unknown','closed'].includes(String(s.state))||!['verified','unknown','not-sent'].includes(String(s.delivery)))fail();
      if(attention&&(s.awaitingLocalInput!==true||(s.state!=='starting'&&s.state!=='working')))fail();
      let report:RemoteTeamStatus['report'];if(Object.hasOwn(s,'report')){const r=remoteTeamObject(s.report);remoteTeamExact(r,['status','summary','provenance','at']);if(r.status!=='done'&&r.status!=='blocked'||r.provenance!=='member'&&r.provenance!=='manual'||typeof r.at!=='string'||!Number.isFinite(Date.parse(r.at)))fail();report={status:r.status,summary:text(r.summary,16000),provenance:r.provenance,at:r.at};}
      return{outcome:'settled',status:{ref:parseRemoteTeamRef(s.ref),state:s.state as RemoteTeamStatus['state'],delivery:s.delivery as RemoteTeamStatus['delivery'],...(report?{report}:{}),...(attention?{awaitingLocalInput:true}:{}),...(hasRefusal?{sourceRefusal:sourceRefusal as RemoteTeamSourceRefusal}:{})}};
    }
    default:return fail();
  }
}
export type RemoteTeamManagementRequest={operation:'permissions'}|{operation:'set-permissions';expectedRevision:number;projectIds:string[]};
export function parseRemoteTeamManagement(value:unknown):RemoteTeamManagementRequest{
  const v=remoteTeamObject(value);if(v.operation==='permissions'){remoteTeamExact(v,['operation']);return{operation:'permissions'};}
  remoteTeamExact(v,['operation','expectedRevision','projectIds']);
  if(v.operation!=='set-permissions'||!Number.isSafeInteger(v.expectedRevision)||Number(v.expectedRevision)<0||!Array.isArray(v.projectIds)||v.projectIds.length>200)fail();
  const projectIds=v.projectIds.map(id=>identifier(id));if(new Set(projectIds).size!==projectIds.length)fail();
  return{operation:'set-permissions',expectedRevision:Number(v.expectedRevision),projectIds};
}
