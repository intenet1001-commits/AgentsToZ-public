/**
 * 앱 설정 → 「기기·동기화」 (Phase A, 2026-12-18): which state this computer is in and which plain buttons that state
 * offers. Pure — no React, no I/O — so the state-to-actions table is unit-tested (tests/device-sync-hub.test.tsx).
 *
 * The status is built from local reads only: this computer's saved connection (portal.json) and, on the Mac app, the
 * automatic setup record (`cloud-status` through the helpdesk path — a file read in the sidecar). Opening the hub never
 * asks Supabase anything.
 */

/** The Mac app runs the single 「동기화 시작」 flow; Windows and the browser build keep the setup wizard (Phase C parity). */
export type DeviceSyncSurface='mac-app'|'other';

/** What this computer's saved connection says. Never carries a key: only presence and the friendly computer name. */
export interface DeviceSyncPortalSnapshot {configured:boolean;pendingRegistration:boolean;deviceName:string|null}

/** The automatic setup record (Contract 1 `CloudView`, narrowed to what the hub reads). Mac app only. */
export interface DeviceSyncCloudSnapshot {
  configured:boolean;connected:boolean;
  job:{id:string;active:boolean;stage:string;mode?:'create'|'join'}|null;
}

export type DeviceSyncReading<T>={state:'loading'}|{state:'failed'}|{state:'ready';value:T};

export type DeviceSyncHubState=
  |{kind:'checking'}
  |{kind:'unknown'}
  |{kind:'not-connected'}
  |{kind:'connecting'}
  /** `cloud`: an automatic setup stopped part-way · `manual`: the wizard saved a connection whose registration is pending. */
  |{kind:'unfinished';via:'cloud'|'manual'}
  |{kind:'connected';deviceName:string|null};

export type DeviceSyncActionId='start'|'move-in'|'add-computer'|'move-out'|'resume'|'view-progress'|'recheck';
/** Where a button leads. `backup-*` open DeviceBackupPanel with that `initialTab` (Contract 2). */
export type DeviceSyncTarget='start-flow'|'setup-choose'|'backup-restore'|'backup-return'|'add-computer-card'|'recheck';
export interface DeviceSyncAction {id:DeviceSyncActionId;primary:boolean;target:DeviceSyncTarget}
/** 「고급」: the install and connection board, the manual setup wizard and the personal web portal. */
export type DeviceSyncAdvancedId='board'|'manual-setup'|'web-portal';
export const DEVICE_SYNC_ADVANCED:readonly DeviceSyncAdvancedId[]=['board','manual-setup','web-portal'];
export interface DeviceSyncActions {main:DeviceSyncAction[];advanced:readonly DeviceSyncAdvancedId[]}

const text=(value:unknown)=>typeof value==='string'?value.trim():'';

/** Reads portal.json's shape defensively. A storage counts as configured only with both its address and public key. */
export function deviceSyncPortalSnapshot(config:unknown):DeviceSyncPortalSnapshot {
  const record=config&&typeof config==='object'&&!Array.isArray(config)?config as Record<string,unknown>:{};
  return {
    configured:!!text(record.supabaseUrl)&&!!text(record.supabaseAnonKey),
    pendingRegistration:record.pendingDeviceRegistration===true,
    deviceName:text(record.deviceName).slice(0,80)||null,
  };
}

/** Narrows a `cloud-status` answer; anything malformed is a failed read, never "not connected". */
export function deviceSyncCloudSnapshot(view:unknown):DeviceSyncCloudSnapshot|null {
  if(!view||typeof view!=='object'||Array.isArray(view))return null;
  const record=view as Record<string,unknown>,job=record.job as Record<string,unknown>|null|undefined;
  if(typeof record.configured!=='boolean'||typeof record.connected!=='boolean')return null;
  if(job!==null&&(typeof job!=='object'||Array.isArray(job)||typeof job.id!=='string'||typeof job.active!=='boolean'||typeof job.stage!=='string'))return null;
  return {configured:record.configured,connected:record.connected,
    job:job?{id:job.id as string,active:job.active as boolean,stage:job.stage as string,...(job.mode==='join'||job.mode==='create'?{mode:job.mode}:{})}:null};
}

/**
 * A saved, registered connection wins: it is what sync actually uses. Without one, the Mac app's setup record tells
 * a running or stopped automatic setup apart from a computer that never started. An unreadable source is 「확인하지
 * 못했어요」, never a guess.
 */
export function deviceSyncHubState({surface,portal,cloud}:{surface:DeviceSyncSurface;portal:DeviceSyncReading<DeviceSyncPortalSnapshot>;cloud:DeviceSyncReading<DeviceSyncCloudSnapshot|null>}):DeviceSyncHubState {
  if(portal.state==='loading')return {kind:'checking'};
  if(portal.state==='failed')return {kind:'unknown'};
  const saved=portal.value;
  if(saved.configured&&!saved.pendingRegistration)return {kind:'connected',deviceName:saved.deviceName};
  if(surface==='mac-app'){
    if(cloud.state==='loading')return {kind:'checking'};
    if(cloud.state==='failed'||!cloud.value)return {kind:'unknown'};
    const job=cloud.value.job;
    if(job?.active)return {kind:'connecting'};
    if(job&&job.stage!=='ready')return {kind:'unfinished',via:'cloud'};
  }
  if(saved.configured&&saved.pendingRegistration)return {kind:'unfinished',via:'manual'};
  return {kind:'not-connected'};
}

/**
 * The buttons for each state. Not connected on the Mac app: 「동기화 시작」(primary) and 「쓰던 컴퓨터에서 옮겨오기」.
 * Connected: 「다른 컴퓨터 추가」 and 「이 컴퓨터를 새 컴퓨터로 옮기기」. A stopped setup offers only 「중단된 연결 이어가기」.
 * Elsewhere 「동기화 시작」 opens the existing setup wizard. 「고급」 is always the same three entries.
 */
export function deviceSyncHubActions(state:DeviceSyncHubState,surface:DeviceSyncSurface):DeviceSyncActions {
  const mac=surface==='mac-app',advanced=DEVICE_SYNC_ADVANCED;
  switch(state.kind){
    case 'checking':return {main:[],advanced};
    case 'unknown':return {main:[{id:'recheck',primary:true,target:'recheck'}],advanced};
    case 'not-connected':return {main:mac
      ?[{id:'start',primary:true,target:'start-flow'},{id:'move-in',primary:false,target:'backup-restore'}]
      :[{id:'start',primary:true,target:'setup-choose'}],advanced};
    case 'connecting':return {main:[{id:'view-progress',primary:true,target:mac?'start-flow':'setup-choose'}],advanced};
    case 'unfinished':return {main:[{id:'resume',primary:true,target:state.via==='cloud'&&mac?'start-flow':'setup-choose'}],advanced};
    case 'connected':return {main:[{id:'add-computer',primary:false,target:'add-computer-card'},{id:'move-out',primary:false,target:'backup-return'}],advanced};
  }
}

/**
 * A setup that finished while no panel watched it (settings closed mid-connection) still has to start sync now:
 * the hub hands a finished, connected job to the app once per job id.
 */
export function deviceSyncJobToAnnounce(cloud:DeviceSyncCloudSnapshot|null,lastAnnounced:string|null):string|null {
  const job=cloud?.job;
  return cloud?.connected&&job&&job.stage==='ready'&&!job.active&&job.id!==lastAnnounced?job.id:null;
}
export const DEVICE_SYNC_ANNOUNCED_JOB_KEY='agentstoz-device-sync-announced-job';

/**
 * Words a person who knows nothing about databases should never meet outside 「고급」 (EXECUTION.md structure principle).
 * Used by the copy guard test on every non-advanced string of the hub and the start flow.
 */
export const DEVICE_SYNC_JARGON=/\b(?:anon|service[_ ]role|SQL|CLI|UUID|ref|RLS|JWT|API)\b/i;
export function deviceSyncJargon(value:string):string|null {
  return DEVICE_SYNC_JARGON.exec(value)?.[0]??null;
}
