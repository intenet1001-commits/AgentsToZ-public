import {invoke} from '@tauri-apps/api/core';
import {normalizeUseServices} from './projectUseMention';
import {isTauri} from './lib/env';
import {communityDevicePlatform,type CommunityDevicePlatform} from './communityDevicePlatform';
import {mainLinkRestartReason,type MainLinkRestartReason} from './deviceHealth';
import {windowsOpsPeerReason,windowsOpsSelfReason,type WindowsOpsPeerReason,type WindowsOpsSelfStatus} from './windowsOpsReceiver';
import {AiTerminalServerResponseError,type AiTerminalTransport} from './aiTerminalClient';
import {normalizeAiTerminalResponse} from './aiTerminalProtocol';
import type {WorkroomTransport} from './WorkroomSessionFooter';
import type {WorkroomMentionProject} from './workroomProjectMention';

/** Another community device this one can drive (src/agentDialogueHost.ts controlDevices). */
export interface CommunityControlDevice {endpointId:string;deviceId:string;displayName:string;kind:'ops'|'project';lastSeenAt:string|null;
  platform:CommunityDevicePlatform|null;opsReceiveReady?:true;windowsAgentReady?:true;
  /** This Mac's last OPS route to the device within two minutes (display only; agentDialogueHost.controlDevicesWithRoutes). */
  route?:'recent-response'|'recent-unreachable';
  /** Why this Mac sees a Windows PC closed to OPS work (display only; agentDialogueHost.controlDevicesWithRoutes, 2026-12-06). */
  opsReceiveBlocked?:WindowsOpsPeerReason}
export interface CommunityControlDevices {inside:boolean;deviceId:string;devices:CommunityControlDevice[];
  /** 이 기기 앞으로 와 있는 읽지 않은 커뮤니티 메시지. 기기 조회가 이미 부르는 status에서 덤으로 온다. */
  unread:number;lastMessageAt:string|null;
  /** Set only while this Mac must be reopened to receive work (its Main link closed); absent otherwise and on older sidecars. */
  restart?:MainLinkRestartReason}

export interface CommunityRemoteProjects {projects:WorkroomMentionProject[];opsTargetId:string|null;deviceName:string}

export function windowsWorkroomTarget(device:Pick<CommunityControlDevice,'platform'|'deviceId'>|undefined):string|undefined{
  return device?.platform==='win32'?device.deviceId:undefined;
}

/** The route's refusal code rides along, so a caller can act on it (the OPS composer tells not-found apart). */
function withServerCode(error:AiTerminalServerResponseError,value:Record<string,any>|null|undefined){
  // `outcome` (not-sent/answered/unknown) is sent only when the Mac knows whether the request reached the other device.
  const outcome=['not-sent','answered','unknown'].includes(value?.outcome)?{outcome:value!.outcome as string}:{};
  return typeof value?.code==='string'?Object.assign(error,{code:value.code as string},outcome):Object.assign(error,outcome);
}
/** Same authenticated channel as 「아젠투지 설정」, on its own route with room for terminal input. */
export async function communityControlRequest(body:Record<string,unknown>):Promise<Record<string,any>>{
  if(isTauri()&&String(import.meta.env.DEV)!=='true'){
    const proxied=await invoke<{status:number;body:Record<string,any>}>('agent_dialogue_control_request',{body});
    const value=proxied?.body;
    if(!Number.isInteger(proxied?.status)||!value||proxied.status<200||proxied.status>=300||value.success!==true)
      throw withServerCode(new AiTerminalServerResponseError(value?.error??'다른 기기의 응답을 확인하지 못했습니다.'),value);
    return value;
  }
  const response=await fetch(`${isTauri()?'http://127.0.0.1:3001':''}/api/agent-dialogue/control`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(30_000),
  });
  const value=await response.json().catch(()=>null);
  if(!response.ok||value?.success!==true)throw withServerCode(new AiTerminalServerResponseError(value?.error??'다른 기기 제어 요청에 실패했습니다.'),value);
  return value;
}
const controlRequest=communityControlRequest;

export async function listCommunityControlDevices():Promise<CommunityControlDevices>{
  const value=await controlRequest({operation:'devices'});
  const devices=(Array.isArray(value.devices)?value.devices:[]).filter((d:any)=>typeof d?.endpointId==='string'&&typeof d?.deviceId==='string')
    .map((d:any)=>({endpointId:d.endpointId,deviceId:d.deviceId,displayName:typeof d.displayName==='string'?d.displayName:d.deviceId,
      kind:d.kind==='project'?'project':'ops',lastSeenAt:typeof d.lastSeenAt==='string'?d.lastSeenAt:null,
      platform:communityDevicePlatform(d.platform),...(d.opsReceiveReady===true?{opsReceiveReady:true as const}:{}),
      ...(d.platform==='win32'&&d.windowsAgentReady===true?{windowsAgentReady:true as const}:{}),
      ...(d.route==='recent-response'||d.route==='recent-unreachable'?{route:d.route as CommunityControlDevice['route']}:{}),
      ...(d.platform==='win32'&&d.opsReceiveReady!==true&&windowsOpsPeerReason(d.opsReceiveBlocked)?{opsReceiveBlocked:windowsOpsPeerReason(d.opsReceiveBlocked)}:{})}) as CommunityControlDevice);
  const restart=mainLinkRestartReason(value.mainLink);
  return {inside:value.inside===true,deviceId:String(value.deviceId??''),devices,
    unread:Number.isSafeInteger(value.unread)&&Number(value.unread)>0?Number(value.unread):0,
    lastMessageAt:typeof value.lastMessageAt==='string'?value.lastMessageAt:null,...(restart?{restart}:{})};
}

/**
 * This Windows install's own OPS receive state (2026-12-06, src/windowsOpsReceiver.ts): null off Windows, and null from an older
 * sidecar that does not know the operation. Anything outside the fixed lists is dropped.
 */
export async function readWindowsOpsReceiver():Promise<WindowsOpsSelfStatus|null>{
  const value=await controlRequest({operation:'windows-ops-receiver'});
  const status=value.windowsOps;
  if(!status||typeof status!=='object'||!['ready','blocked','unknown'].includes(status.receive))return null;
  const reason=windowsOpsSelfReason(status.reason);
  return {receive:status.receive as WindowsOpsSelfStatus['receive'],...(reason?{reason}:{})};
}

/** The other Mac's answer: `{ok:true, body}` or `{ok:false, error}` (agentDialogueHost.controlPoll). */
async function callDevice(endpointId:string,request:Record<string,unknown>,expectedTargetDeviceId?:string):Promise<Record<string,any>>{
  const {response}=await controlRequest({operation:'call',targetEndpointId:endpointId,request,
    ...(expectedTargetDeviceId?{expectedTargetDeviceId}:{})});
  if(!response||typeof response!=='object')throw new AiTerminalServerResponseError('다른 기기의 응답을 확인하지 못했습니다.');
  if(response.ok!==true)throw new AiTerminalServerResponseError(typeof response.error==='string'?response.error:'다른 기기에서 요청을 처리하지 못했습니다.');
  return response.body&&typeof response.body==='object'?response.body:{};
}

const safeId=(value:unknown)=>typeof value==='string'&&/^[A-Za-z0-9_-]{8,128}$/.test(value);
export async function loadCommunityRemoteProjects(endpointId:string,windowsDeviceId?:string):Promise<CommunityRemoteProjects>{
  const body=await callDevice(endpointId,{kind:'projects'},windowsDeviceId);
  if(windowsDeviceId&&body.windowsWorkroomReady!==true)
    throw new AiTerminalServerResponseError('이 Windows PC가 원격 워크룸의 준비 상태를 확인하지 않았습니다. PC의 AgentsToZ 앱과 커뮤니티 연결을 확인하세요.');
  if(!Array.isArray(body.projects))throw new AiTerminalServerResponseError('다른 기기의 프로젝트 목록을 확인하지 못했습니다.');
  const projects=body.projects.filter((p:any)=>safeId(p?.targetId)&&typeof p?.label==='string')
    .map((p:any)=>({targetId:p.targetId,label:String(p.label).replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,120),
      ...(safeId(p.projectTargetId)?{projectTargetId:p.projectTargetId}:{}),
      ...(p.scope==='main'||p.scope==='worktree'?{scope:p.scope}:{}),worktreeCapable:p.worktreeCapable===true,
      ...(p.useServices !== undefined ? {useServices: normalizeUseServices(p.useServices)} : {})}));
  return {projects,opsTargetId:safeId(body.opsTargetId)?body.opsTargetId:null,
    deviceName:typeof body.deviceName==='string'&&body.deviceName.trim()?body.deviceName.trim().slice(0,60):'다른 기기'};
}

/** The Workroom screen's transports, pointed at another community Mac instead of this one. */
export function communityTerminalTransport(endpointId:string,windowsDeviceId?:string):AiTerminalTransport{
  return async request=>normalizeAiTerminalResponse((await callDevice(endpointId,{kind:'terminal',body:request},windowsDeviceId)).result);
}
export function communityWorkroomTransport(endpointId:string,windowsDeviceId?:string):WorkroomTransport{
  return async request=>{
    const {normalizeMobileWorkspaceResult}=await import('./mobileWorkspaceProtocol');
    return normalizeMobileWorkspaceResult((await callDevice(endpointId,{kind:'terminal',body:request as unknown as Record<string,unknown>},windowsDeviceId)).result);
  };
}
