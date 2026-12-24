/**
 * How the 대화 세션 tab reads each device's projects and sessions (B0, 2026-12-06 — moved out of
 * src/WorkroomSessionDirectory.tsx unchanged, so the main window's palette can build its own SessionDirectoryInventory
 * with the same reads and the same owner checks).
 *
 * - This Mac: one `list` plus the runtime's target discovery; the registry stays authoritative
 *   (`reconcileRegisteredWorkroomTargets`).
 * - Another Mac: its project list over the community control mailbox and one `list` there. A Windows receiver confirms
 *   ConPTY before its terminal inventory is polled.
 * - Every terminal request re-checks the device's owner first: a Mac replaced under the same endpoint is refused, and the
 *   caller's unsent draft stays (the error says so).
 *
 * No new remote action: only `listCommunityControlDevices`, `loadCommunityRemoteProjects` and the terminal `list`.
 */
import {localAiTerminalTransport,type AiTerminalTransport} from './aiTerminalClient';
import {createTerminalRequester} from './aiTerminalScheduling';
import {workroomCapableDevices} from './communityDevicePlatform';
import {communityTerminalTransport,loadCommunityRemoteProjects,windowsWorkroomTarget,type CommunityControlDevice,type CommunityRemoteProjects} from './agentDialogueControlClient';
import {communityDeviceLabel} from './workroomDeviceLabel';
import {AgentRuntimeClient} from '../packages/runtime-sdk/client';
import {reconcileRegisteredWorkroomTargets,type WorkroomMentionProject} from './workroomProjectMention';
import type {AiTerminalRequest,AiTerminalResponse} from './aiTerminalProtocol';
import {SESSION_DIRECTORY_MAX_DEVICES,sessionDirectoryDeviceKey,type SessionDirectoryDevice,type SessionDirectoryLoad} from './workroomSessionDirectoryModel';

export type SessionDirectoryTerminalRequest=(request:Omit<AiTerminalRequest,'requestId'>)=>Promise<AiTerminalResponse>;

/** This Mac as a directory device (label: the device name, or 「이 기기」). */
export const localSessionDirectoryDevice=(label?:string):SessionDirectoryDevice=>({endpointId:'',deviceId:'local',label:label?.trim()||'이 기기',local:true});
/** A community Mac as a directory device; a Windows PC carries its receiver id. */
export const peerSessionDirectoryDevice=(device:CommunityControlDevice):SessionDirectoryDevice=>({endpointId:device.endpointId,deviceId:device.deviceId,label:communityDeviceLabel(device.displayName),local:false,windowsDeviceId:windowsWorkroomTarget(device)});

/** The Macs a directory may list from a community roster: Workroom-capable, this Mac's slot kept. Pure. */
export function sessionDirectoryPeers<T extends CommunityControlDevice>(devices:readonly T[]):{peers:T[];limited:boolean}{
  const eligible=workroomCapableDevices(devices),peers=eligible.slice(0,SESSION_DIRECTORY_MAX_DEVICES-1);
  return {peers,limited:eligible.length>peers.length};
}

export interface SessionDirectoryRequesters {
  /** Throws when `device` is not the Mac now listed under its endpoint (owner or Windows receiver changed). */
  assertDeviceOwner(device:SessionDirectoryDevice):void;
  /** The device's terminal transport, owner-checked on every request. */
  ownedTerminalTransport(device:SessionDirectoryDevice):AiTerminalTransport;
  /** One scheduled requester per device key, replaced when its owner changes. */
  requester(key:string,deviceId?:string):SessionDirectoryTerminalRequest;
  /** Forgets requesters of devices no longer listed. */
  retain(keys:ReadonlySet<string>):void;
}

/** Owner-checked terminal requesters over the current community roster (`devices` is read on every request). */
export function createSessionDirectoryRequesters(devices:()=>readonly CommunityControlDevice[]):SessionDirectoryRequesters{
  const requesters=new Map<string,{deviceId:string;windowsDeviceId?:string;request:SessionDirectoryTerminalRequest}>();
  const assertDeviceOwner=(device:SessionDirectoryDevice)=>{
    if(device.local)return;
    const peer=devices().find(item=>item.endpointId===device.endpointId);
    if(peer?.deviceId!==device.deviceId||windowsWorkroomTarget(peer)!==device.windowsDeviceId)
      throw new Error('대상 기기의 연결 소유자를 다시 확인하세요. 작성한 요청은 보존했습니다.');
  };
  const ownedTerminalTransport=(device:SessionDirectoryDevice):AiTerminalTransport=>{
    const transport=device.local?localAiTerminalTransport:communityTerminalTransport(device.endpointId,device.windowsDeviceId);
    return request=>{assertDeviceOwner(device);return transport(request);};
  };
  const requester=(key:string,deviceId?:string)=>{
    const peer=devices().find(item=>item.endpointId===key);
    const owner=key==='local'?'local':deviceId??peer?.deviceId??'';
    const windowsDeviceId=windowsWorkroomTarget(peer);
    const prior=requesters.get(key);if(prior?.deviceId===owner&&prior.windowsDeviceId===windowsDeviceId)return prior.request;
    const next=createTerminalRequester(ownedTerminalTransport({endpointId:key,deviceId:owner,label:'',local:key==='local',windowsDeviceId}),key!=='local');
    requesters.set(key,{deviceId:owner,windowsDeviceId,request:next});return next;
  };
  const retain=(keys:ReadonlySet<string>)=>{for(const key of requesters.keys())if(!keys.has(key))requesters.delete(key);};
  return {assertDeviceOwner,ownedTerminalTransport,requester,retain};
}

export interface SessionDirectoryLoaderOptions {
  /** This Mac's registered projects (read at each load: the latest registry). */
  projects:()=>WorkroomMentionProject[];
  /** This Mac's OPS project (read at each load). */
  opsTargetId:()=>string|null|undefined;
  /** The device's terminal requester (see `createSessionDirectoryRequesters`). */
  requester:(key:string,deviceId?:string)=>SessionDirectoryTerminalRequest;
  /** Tests: this Mac's runtime target discovery; null when it could not be read (the registry then stands alone). */
  discoverTargets?:()=>Promise<{targets:WorkroomMentionProject[]}|null>;
  /** Tests: another Mac's project list. */
  remoteProjects?:(endpointId:string,windowsDeviceId?:string)=>Promise<Pick<CommunityRemoteProjects,'projects'|'opsTargetId'>>;
}

/** The inventory's per-device read (SessionDirectoryInventory `load`). */
export function createSessionDirectoryLoader(options:SessionDirectoryLoaderOptions):(device:SessionDirectoryDevice)=>Promise<SessionDirectoryLoad>{
  const discover=options.discoverTargets??(()=>new AgentRuntimeClient().targets({includeProductUses:true}).catch(()=>null));
  const remote=options.remoteProjects??loadCommunityRemoteProjects;
  return async device=>{
    const key=sessionDirectoryDeviceKey(device);
    if(device.local){
      const [result,targets]=await Promise.all([options.requester(key,device.deviceId)({operation:'list'}),discover()]);
      if(!result.sessions)throw new Error('이 기기의 작업 세션 목록을 확인하지 못했습니다.');
      const supplied=options.projects();
      const discovered=targets?.targets;
      return {projects:discovered?reconcileRegisteredWorkroomTargets(supplied,discovered):supplied,sessions:result.sessions,opsTargetId:options.opsTargetId()??null};
    }
    const projects=remote(device.endpointId,device.windowsDeviceId);
    // A Windows receiver confirms ConPTY before polling the terminal inventory.
    if(device.windowsDeviceId)await projects;
    const [projectList,result]=await Promise.all([projects,options.requester(key,device.deviceId)({operation:'list'})]);
    if(!result.sessions)throw new Error('그 기기의 작업 세션 목록을 확인하지 못했습니다.');
    return {projects:projectList.projects,sessions:result.sessions,opsTargetId:projectList.opsTargetId};
  };
}
