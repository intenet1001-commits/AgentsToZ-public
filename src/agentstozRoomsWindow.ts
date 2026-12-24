import {isTauri} from './lib/env';
import {parseRoomKey,ROOM_ALL} from './agentstozRooms';
import {threadId as isThreadId,type WorkroomThreadSummary} from './workroomThreadProtocol';

/**
 * The 「아젠투지 대화」 window's route and hand-offs (2026-11-07).
 *
 * In the Mac app, Rust creates the one window (`open_agentstoz_rooms_window`, src-tauri/src/rooms_window.rs) and switches
 * its room when it is opened again. In the local web build it is an ordinary named `window.open`, so a second open reuses
 * the same tab. The room grammar is `parseRoomKey`; tests/fixtures/agentstoz-rooms-window-golden.json keeps Rust equal.
 */
export const AGENTSTOZ_ROOMS_LABEL='agentstoz-rooms';
export const AGENTSTOZ_ROOMS_ROOM_EVENT='agentstoz-rooms:room';
export const AGENTSTOZ_ROOMS_ACTION_EVENT='agentstoz-rooms:action';

/** `?agentstoz-rooms=1` with an optional `room`, and no other key. Anything else is not this window. */
export function parseAgentstozRoomsWindow(search:string):{room:string}|null{
  if(!search.startsWith('?agentstoz-rooms=1'))return null;
  const params=new URLSearchParams(search),keys=[...params.keys()];
  if(params.get('agentstoz-rooms')!=='1'||new Set(keys).size!==keys.length||keys.some(key=>key!=='agentstoz-rooms'&&key!=='room'))return null;
  // A hand-written room that is not a room opens 전체방; Rust never builds one.
  return {room:parseRoomKey(params.get('room'))};
}
export const agentstozRoomsQuery=(room:string)=>`?agentstoz-rooms=1&room=${parseRoomKey(room)}`;

export async function openAgentstozRoomsWindow(room:string=ROOM_ALL):Promise<void>{
  const key=parseRoomKey(room);
  if(isTauri()){
    const {invoke}=await import('@tauri-apps/api/core');
    await invoke('open_agentstoz_rooms_window',{room:key});
    return;
  }
  const opened=window.open(new URL('/'+agentstozRoomsQuery(key),window.location.href).toString(),AGENTSTOZ_ROOMS_LABEL,'popup=yes,width=980,height=720');
  if(!opened)throw new Error('브라우저가 새 창을 막았습니다. 이 페이지의 팝업을 허용한 뒤 다시 눌러 주세요.');
}

/**
 * What the rooms window asks the main window to do. Both only open a Workroom screen there; neither sends work.
 * The main window acts only on a device it lists itself (`agentstozRoomsActionTarget`).
 */
export type AgentstozThreadWorkroomAction={
  kind:'thread-workroom';key:string;targetId:string;threadId:string;sessionId:string;participantTargetId?:string;
};
export type AgentstozRoomsAction={kind:'device-workroom';key:string}|{kind:'ops-workroom'}|AgentstozThreadWorkroomAction;
const ENDPOINT=/^[A-Za-z0-9_-]{1,128}$/;
export function parseAgentstozRoomsAction(value:unknown):AgentstozRoomsAction|null{
  const v=value as Record<string,unknown>|null;
  if(!v||typeof v!=='object'||Array.isArray(v))return null;
  if(v.kind==='thread-workroom'){
    if(Object.keys(v).some(key=>!['kind','key','targetId','threadId','sessionId','participantTargetId'].includes(key))
      ||typeof v.key!=='string'||!ENDPOINT.test(v.key)||!isThreadId(v.targetId)||!isThreadId(v.threadId)||!isThreadId(v.sessionId)
      ||v.participantTargetId!==undefined&&!isThreadId(v.participantTargetId))return null;
    return {kind:v.kind,key:v.key,targetId:v.targetId,threadId:v.threadId,sessionId:v.sessionId,
      ...(v.participantTargetId===undefined?{}:{participantTargetId:v.participantTargetId})};
  }
  if(v.kind==='device-workroom'&&typeof v.key==='string'&&ENDPOINT.test(v.key))return {kind:'device-workroom',key:v.key};
  if(v.kind==='ops-workroom'&&(v.key===undefined||v.key===null))return {kind:'ops-workroom'};
  return null;
}
/** The main window's reading of a hand-off: a device must be one it lists now, and the OPS workroom must exist here. */
export function agentstozRoomsActionTarget(action:AgentstozRoomsAction|null,devices:readonly {key:string}[],opsAvailable:boolean):AgentstozRoomsAction|null{
  if(!action)return null;
  if(action.kind!=='ops-workroom')return devices.some(d=>d.key===action.key)?action:null;
  return opsAvailable?action:null;
}
export interface AgentstozThreadWorkroom {
  targetId:string;thread:WorkroomThreadSummary & {sessionId:string};
}

/** Reopen only the still-pending session in the clicked row, under the device's existing community access. */
export async function readAgentstozThreadWorkroom(action:AgentstozThreadWorkroomAction):Promise<AgentstozThreadWorkroom>{
  const {communityWorkroomTransport,communityTerminalTransport}=await import('./agentDialogueControlClient');
  const requestId=crypto.randomUUID();
  const {action:responseAction,threads:result}=await communityWorkroomTransport(action.key)({
    operation:'workspace',requestId,targetId:action.targetId,workspace:{action:'workroom.threads.read',thread:{threadId:action.threadId}},
  });
  if(responseAction!=='workroom.threads.read')throw Error('업무 스레드 읽기 응답을 확인하지 못했습니다.');
  const thread=result?.thread;
  if(result?.refusal){
    if(result.refusal.requestId!==requestId)throw Error('워크룸의 응답을 확인하지 못했습니다.');
    throw Error(result.refusal.message);
  }
  if(!thread||thread.id!==action.threadId||thread.execution)throw Error('요청한 업무 스레드를 확인할 수 없습니다.');
  const participant=thread.participants?.find(member=>member.targetId===action.participantTargetId);
  if((thread.participants&&!participant)||(!thread.participants&&action.participantTargetId!==undefined))
    throw Error('답변할 프로젝트 워크룸을 확인할 수 없습니다.');
  const selected=participant??thread;
  if(thread.state==='closed'||selected.state!=='needs-answer'||selected.sessionId!==action.sessionId)
    throw Error('답변 대기 상태가 바뀌었습니다. 전체방에서 질문을 다시 확인하세요.');
  const targetId=participant?.targetId??action.targetId;
  const {sessions}=await communityTerminalTransport(action.key)({operation:'list',requestId:crypto.randomUUID()});
  if(!sessions?.some(session=>session.id===action.sessionId&&session.targetId===targetId&&session.agent===selected.agent&&session.state==='running'))
    throw Error('질문을 보낸 워크룸 세션을 현재 열 수 없습니다.');
  return {targetId,thread:{id:participant?.threadId??thread.id,title:thread.title,agent:selected.agent,sessionId:action.sessionId,
    state:selected.state,revision:selected.revision,createdAt:thread.createdAt,updatedAt:thread.updatedAt}};
}
/** The web build has no native window channel; the two tabs share this one instead. */
const WEB_CHANNEL='agentstoz-rooms:action';
export async function requestAgentstozRoomsAction(action:AgentstozRoomsAction):Promise<void>{
  if(isTauri()){
    const {invoke}=await import('@tauri-apps/api/core');
    const {kind,...args}=action;
    if(action.kind==='thread-workroom'){
      const {key,targetId,threadId,sessionId,participantTargetId}=action;
      await invoke('agentstoz_rooms_action',{kind,key,thread:{targetId,threadId,sessionId,participantTargetId}});
    }else await invoke('agentstoz_rooms_action',{kind,...args});
    return;
  }
  if(typeof BroadcastChannel==='undefined')throw new Error('이 브라우저에서는 본창으로 넘길 수 없습니다.');
  const channel=new BroadcastChannel(WEB_CHANNEL);channel.postMessage(action);channel.close();
}
/** The main window's listener for both transports. Returns the cleanup. */
export function listenAgentstozRoomsActions(onAction:(action:AgentstozRoomsAction)=>void):()=>void{
  let stopped=false,unlisten:(()=>void)|null=null;
  const take=(payload:unknown)=>{const action=parseAgentstozRoomsAction(payload);if(action&&!stopped)onAction(action);};
  if(isTauri()){
    void import('@tauri-apps/api/event').then(({listen})=>listen(AGENTSTOZ_ROOMS_ACTION_EVENT,event=>take(event.payload)))
      .then(stop=>{if(stopped)stop();else unlisten=stop;}).catch(()=>{/* No hand-offs; the rooms window reports the failed call itself. */});
    return ()=>{stopped=true;unlisten?.();};
  }
  if(typeof BroadcastChannel==='undefined')return ()=>{};
  const channel=new BroadcastChannel(WEB_CHANNEL);channel.onmessage=event=>take(event.data);
  return ()=>{stopped=true;channel.close();};
}
/** The rooms window's listener for 「open me at this room」 from a second entry. Returns the cleanup. */
export function listenAgentstozRoomSwitch(onRoom:(room:string)=>void):()=>void{
  if(!isTauri())return ()=>{};
  let stopped=false,unlisten:(()=>void)|null=null;
  void import('@tauri-apps/api/event').then(({listen})=>listen(AGENTSTOZ_ROOMS_ROOM_EVENT,event=>{if(!stopped)onRoom(parseRoomKey(event.payload));}))
    .then(stop=>{if(stopped)stop();else unlisten=stop;}).catch(()=>{/* The window still works; a second entry just does not switch rooms. */});
  return ()=>{stopped=true;unlisten?.();};
}
