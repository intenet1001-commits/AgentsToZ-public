/**
 * 전체방 from the phone (PLAN P3): `room.post` carries the phone's post as typed — leading @mentions, text, 질문/작업 — and the
 * connected Mac routes it with the same router as its own 전체방 (src/agentstozRoomRouter.ts). A question runs that Mac's fan-out
 * to the named devices (or every OPS that can answer) and answers with the same cards as `community.ask`; a task goes to one
 * device under the post's ID and answers with a short receipt.
 *
 * Not advertised in the capability list (the extended list is full): an older Mac refuses the action, and the phone then keeps
 * `community.ask` for a post that names nobody and says the Mac needs an update for one that does.
 * The post ID is the fanoutId or the requestId: pressing again after an unknown outcome reuses it, so nothing runs twice.
 */
import {opsRequestText} from './opsRequestProtocol';
import {REMOTE_COMMUNITY_ASK_MAX_BYTES} from './remoteCommunityAsks';
import {isCommunityDeviceRef} from './remoteCommunity';

export const REMOTE_ROOM_POST_ACTION='room.post' as const;
export const REMOTE_ROOM_TASKS_ACTION='room.tasks' as const;
export const REMOTE_ROOM_TASK_LIMIT=3;
export type RemoteRoomPostMode='ask'|'task';
export interface RemoteRoomPostTask {mode:'task';device:string;requestId:string}
export interface RemoteRoomTask {
  requestId:string;
  device:string;
  at:number;
  label:string;
  settled:boolean;
  result?:string;
  shortened?:true;
}
export const REMOTE_ROOM_POST_OLDER_MAC='연결한 Mac을 업데이트하면 @로 기기를 골라 묻거나 작업을 맡길 수 있어요. 지금은 @ 없이 쓰면 물을 수 있는 OPS 모두에게 묻습니다.';
export const remoteRoomPostTaskLine=(task:RemoteRoomPostTask)=>`${task.device} 작업 기록을 받았습니다.`;

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const fail=():never=>{throw new Error('전체방 글 형식이 올바르지 않습니다.');};

export function normalizeRemoteRoomTaskIds(value:unknown):string[]{
  if(!Array.isArray(value)||value.length<1||value.length>REMOTE_ROOM_TASK_LIMIT
    ||!value.every(id=>typeof id==='string'&&UUID.test(id)))return fail();
  const ids=value.map(id=>id.toLowerCase());
  if(new Set(ids).size!==ids.length)return fail();
  return ids;
}

export function normalizeRemoteRoomTasks(value:unknown):RemoteRoomTask[]{
  if(!Array.isArray(value)||value.length>REMOTE_ROOM_TASK_LIMIT)return fail();
  const seen=new Set<string>();
  return value.map(task=>{
    if(!task||typeof task!=='object'||Array.isArray(task)
      ||Object.keys(task).some(key=>!['requestId','device','at','label','settled','result','shortened'].includes(key)))return fail();
    const [requestId]=normalizeRemoteRoomTaskIds([task.requestId]);
    if(!requestId||seen.has(requestId)||typeof task.device!=='string'||!task.device||Array.from(task.device).length>80||CONTROL.test(task.device)
      ||!Number.isSafeInteger(task.at)||task.at<0||task.at>8.64e15
      ||typeof task.label!=='string'||!task.label||Array.from(task.label).length>100||CONTROL.test(task.label)
      ||typeof task.settled!=='boolean'||task.result!==undefined&&(typeof task.result!=='string'||Array.from(task.result).length>300||CONTROL.test(task.result))
      ||task.shortened!==undefined&&task.shortened!==true)return fail();
    seen.add(requestId);
    return {...task,requestId} as RemoteRoomTask;
  });
}

/** The Mac's strict read of the phone's post; also what the phone checks before sending. Throws on anything else. */
export function remoteRoomPostRequest(value:{postId?:unknown;text?:unknown;postMode?:unknown;deviceRef?:unknown}):{postId:string;text:string;postMode:RemoteRoomPostMode;deviceRef?:string}{
  if(typeof value.postId!=='string'||!UUID.test(value.postId))return fail();
  if(value.postMode!=='ask'&&value.postMode!=='task')return fail();
  const deviceRef=value.deviceRef;
  if(deviceRef!==undefined&&(value.postMode!=='task'||!isCommunityDeviceRef(deviceRef)))return fail();
  let text:string;try{text=opsRequestText(value.text,REMOTE_COMMUNITY_ASK_MAX_BYTES);}catch{return fail();}
  return {postId:value.postId.toLowerCase(),text,postMode:value.postMode,...(deviceRef?{deviceRef}:{})};
}
/** The phone's strict read of a task receipt. */
export function normalizeRemoteRoomPostTask(value:unknown):RemoteRoomPostTask{
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['mode','device','requestId'].includes(k)))return fail();
  const v=value as Record<string,unknown>;
  if(v.mode!=='task'||typeof v.device!=='string'||!v.device||v.device.length>80||CONTROL.test(v.device)||typeof v.requestId!=='string'||!UUID.test(v.requestId))return fail();
  return {mode:'task',device:v.device,requestId:v.requestId};
}
