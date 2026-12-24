/**
 * Asking the 대화 세션 tab to open one session, one saved conversation, or one of its views (B0, 2026-12-06). Modelled on
 * src/workroomDeviceSelection.ts: the asking screen (the main window's palette) is outside the tab, which loads lazily,
 * so the request is written to this window's sessionStorage and announced with one event.
 *
 * The tab opens it through its own paths only — `openSession` (re-reads that device, checks its owner, keeps an unsent
 * draft) and, for a saved conversation, the resume review (never an execute without the person's click). A request whose
 * device owner no longer matches is refused and kept until it expires. A waiting request expires after 30 seconds, so an
 * old intent never opens something later by surprise.
 */
export const WORKROOM_SESSION_OPEN_EVENT='agentstoz:workroom-session-open';
export const WORKROOM_SESSION_OPEN_PENDING_KEY='agentstoz-workroom-session-open-pending';
export const WORKROOM_DIRECTORY_VIEW_EVENT='agentstoz:workroom-directory-view';
export const WORKROOM_DIRECTORY_VIEW_PENDING_KEY='agentstoz-workroom-directory-view-pending';
/** A waiting request is dropped after this long. */
export const WORKROOM_SESSION_OPEN_TTL_MS=30_000;

export type WorkroomDirectoryView='devices'|'timeline';
export const WORKROOM_DIRECTORY_VIEWS:readonly WorkroomDirectoryView[]=['devices','timeline'];

/** A live session on one device: `deviceKey` is 'local' or the community endpoint, `deviceId` its owner when asked. */
export interface WorkroomSessionOpenTarget {deviceKey:string;deviceId:string;sessionId:string}
/** A saved conversation on this Mac (the only Mac whose history this window may read). */
export interface WorkroomConversationOpenTarget {conversationId:string}
export type WorkroomSessionOpenRequest=(WorkroomSessionOpenTarget|WorkroomConversationOpenTarget)&{nonce:number;requestedAt:number};
export interface WorkroomDirectoryViewRequest {view:WorkroomDirectoryView;nonce:number;requestedAt:number}

const ID=/^[A-Za-z0-9._:@-]{1,200}$/;
const text=(value:unknown)=>typeof value==='string'&&ID.test(value)?value:null;
const time=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&value>0?value:null;
let nonce=0;

function announce(storageKey:string,event:string,value:object){
  try{sessionStorage.setItem(storageKey,JSON.stringify(value));}catch{/* per-window convenience only */}
  try{window.dispatchEvent(new CustomEvent(event,{detail:value}));}catch{/* no window */}
}

/** Asks the 대화 세션 tab to open a live session or a saved conversation. Returns the request it announced. */
export function requestWorkroomSessionOpen(target:WorkroomSessionOpenTarget|WorkroomConversationOpenTarget,now:number=Date.now()):WorkroomSessionOpenRequest{
  const request:WorkroomSessionOpenRequest='conversationId' in target
    ?{conversationId:target.conversationId,nonce:++nonce,requestedAt:now}
    :{deviceKey:target.deviceKey,deviceId:target.deviceId,sessionId:target.sessionId,nonce:++nonce,requestedAt:now};
  announce(WORKROOM_SESSION_OPEN_PENDING_KEY,WORKROOM_SESSION_OPEN_EVENT,request);
  return request;
}

/** Asks the 대화 세션 tab to show 「기기별」 or 「시간순」. */
export function requestWorkroomDirectoryView(view:WorkroomDirectoryView,now:number=Date.now()):WorkroomDirectoryViewRequest{
  const request={view,nonce:++nonce,requestedAt:now};
  announce(WORKROOM_DIRECTORY_VIEW_PENDING_KEY,WORKROOM_DIRECTORY_VIEW_EVENT,request);
  return request;
}

/** A usable open request, or null: wrong shape, from outside this window, or expired. Pure. */
export function workroomSessionOpenRequest(detail:unknown,now:number=Date.now()):WorkroomSessionOpenRequest|null{
  if(!detail||typeof detail!=='object')return null;
  const value=detail as Record<string,unknown>;
  const at=time(value.requestedAt);
  if(typeof value.nonce!=='number'||!Number.isFinite(value.nonce)||!at||workroomSessionOpenExpired(at,now))return null;
  if('conversationId' in value){
    const conversationId=text(value.conversationId);
    return conversationId?{conversationId,nonce:value.nonce,requestedAt:at}:null;
  }
  const deviceKey=text(value.deviceKey),deviceId=text(value.deviceId),sessionId=text(value.sessionId);
  return deviceKey&&deviceId&&sessionId?{deviceKey,deviceId,sessionId,nonce:value.nonce,requestedAt:at}:null;
}

/** A usable view request, or null. Pure. */
export function workroomDirectoryViewRequest(detail:unknown,now:number=Date.now()):WorkroomDirectoryViewRequest|null{
  if(!detail||typeof detail!=='object')return null;
  const value=detail as Record<string,unknown>,at=time(value.requestedAt);
  if(!WORKROOM_DIRECTORY_VIEWS.includes(value.view as WorkroomDirectoryView)||typeof value.nonce!=='number'||!Number.isFinite(value.nonce)||!at||workroomSessionOpenExpired(at,now))return null;
  return {view:value.view as WorkroomDirectoryView,nonce:value.nonce,requestedAt:at};
}

/** Whether a request made at `requestedAt` is too old to act on. A clock that went back counts as fresh. Pure. */
export function workroomSessionOpenExpired(requestedAt:number,now:number=Date.now()):boolean{
  return now-requestedAt>WORKROOM_SESSION_OPEN_TTL_MS;
}

function take<T>(key:string,parse:(value:unknown,now:number)=>T|null,now:number):T|null{
  try{
    const raw=sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    return raw?parse(JSON.parse(raw),now):null;
  }catch{return null;}
}

/** The open request waiting for a tab that was not mounted when it was made — consumed on read. */
export function takePendingWorkroomSessionOpen(now:number=Date.now()):WorkroomSessionOpenRequest|null{
  return take(WORKROOM_SESSION_OPEN_PENDING_KEY,workroomSessionOpenRequest,now);
}
/** The view request waiting for the tab — consumed on read. */
export function takePendingWorkroomDirectoryView(now:number=Date.now()):WorkroomDirectoryViewRequest|null{
  return take(WORKROOM_DIRECTORY_VIEW_PENDING_KEY,workroomDirectoryViewRequest,now);
}

export type WorkroomSessionOpenDecision<S>=
 |{kind:'wait'}
 |{kind:'open';snapshot:S}
 |{kind:'refuse';message:string}
 |{kind:'expired'};

/**
 * What the tab does with a live-session request now. Waits until that device's list has been read; refuses (keeping the
 * request) when the device's owner is no longer the one asked for; expires after the TTL. Pure.
 */
export function decideWorkroomSessionOpen<S extends {device:{local:boolean;endpointId:string;deviceId:string};observedAt:number|null}>(
  request:WorkroomSessionOpenTarget&{requestedAt:number},snapshots:readonly S[],now:number=Date.now()):WorkroomSessionOpenDecision<S>{
  if(workroomSessionOpenExpired(request.requestedAt,now))return {kind:'expired'};
  const snapshot=snapshots.find(item=>(item.device.local?'local':item.device.endpointId)===request.deviceKey);
  if(!snapshot)return {kind:'wait'};
  if(snapshot.device.deviceId!==request.deviceId)return {kind:'refuse',message:'요청한 기기의 원래 소유자를 현재 목록에서 확인하지 못했습니다. 요청은 보존했습니다.'};
  if(!snapshot.observedAt)return {kind:'wait'};
  return {kind:'open',snapshot};
}
