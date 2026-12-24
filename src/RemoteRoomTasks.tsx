import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {commonMemoryUuid} from './commonMemoryCrypto';
import type {MobileWorkspaceRequest,MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {normalizeRemoteRoomTaskIds,REMOTE_ROOM_TASK_LIMIT,REMOTE_ROOM_TASKS_ACTION,type RemoteRoomTask} from './remoteRoomPost';
import {workroomEffortUnsupported} from './workroomEffortView';
import {phoneDateTime} from './phoneTime';
import {ladderStepFromRoomTaskLabel,observeLadder,readLadderTracks,type LadderTrack} from './requestLadder';
import {RequestLadderView,requestAlertsSender,watchRequest} from './RequestLadderView';
import {communityDeviceShortName} from './workroomDeviceLabel';

function readTaskIds(key:string):string[]{
  try{return normalizeRemoteRoomTaskIds(JSON.parse(localStorage.getItem(key)??'[]'));}
  catch{return [];}
}

export function useRemoteRoomTasks(key:string,opsTargetId:string|undefined,visible:boolean,
  transport:(request:MobileWorkspaceRequest)=>Promise<MobileWorkspaceResult>){
  const [ids,setIds]=useState(()=>key?readTaskIds(key):[]);
  const idsRef=useRef(ids);
  const [tasks,setTasks]=useState<RemoteRoomTask[]>([]);
  const [supported,setSupported]=useState<boolean|null>(null);
  const [error,setError]=useState(false);
  const [busy,setBusy]=useState(false);
  const transportRef=useRef(transport);transportRef.current=transport;
  const inFlight=useRef(false);
  const outstanding=ids.some(id=>!tasks.some(task=>task.requestId===id&&task.settled));
  const refresh=useCallback(async(requestId?:string)=>{
    const requestedIds=requestId?ids.filter(id=>id===requestId):ids;
    if(!visible||document.hidden||!opsTargetId||!requestedIds.length||supported===false||inFlight.current)return;
    inFlight.current=true;setBusy(true);
    try{
      const answer=await transportRef.current({operation:'workspace',requestId:commonMemoryUuid(),targetId:opsTargetId,
        workspace:{action:REMOTE_ROOM_TASKS_ACTION,taskIds:requestedIds}});
      if(answer.action!==REMOTE_ROOM_TASKS_ACTION||!answer.roomTasks||answer.roomTasks.some(task=>!requestedIds.includes(task.requestId)))
        throw Error('전체방 작업 응답 형식 오류');
      // A targeted read must leave the other requests' results in place.
      setTasks(prior=>[...answer.roomTasks!,...prior.filter(task=>!requestedIds.includes(task.requestId))]);
      setSupported(true);setError(false);
    }catch(error){
      if(workroomEffortUnsupported(error))setSupported(false);
      else setError(true);
    }finally{inFlight.current=false;setBusy(false);}
  },[ids,opsTargetId,supported,visible]);
  useEffect(()=>{
    if(!visible||!ids.length||supported===false)return;
    const read=()=>{void refresh();};
    read();
    document.addEventListener('visibilitychange',read);
    const timer=outstanding?setInterval(read,12_000):undefined;
    return ()=>{document.removeEventListener('visibilitychange',read);if(timer!==undefined)clearInterval(timer);};
  },[ids.length,outstanding,refresh,supported,visible]);
  const storeIds=useCallback((next:string[])=>{
    idsRef.current=next;setIds(next);
    if(key)try{localStorage.setItem(key,JSON.stringify(next));}catch{/* This app session still keeps the IDs. */}
  },[key]);
  const remember=(id:string)=>{
    if(!idsRef.current.includes(id))storeIds([id,...idsRef.current].slice(0,REMOTE_ROOM_TASK_LIMIT));
  };
  const forget=(id:string)=>{
    if(idsRef.current.includes(id))storeIds(idsRef.current.filter(value=>value!==id));
  };
  const visibleTasks=useMemo(()=>tasks.filter(task=>ids.includes(task.requestId)),[ids,tasks]);
  // 진행 단계 (src/requestLadder.ts): the time this phone first saw each step, kept per request in this browser.
  const ladderKey=key?key+'.ladder':'';
  const [tracks,setTracks]=useState<Record<string,LadderTrack>>(()=>{try{return ladderKey?readLadderTracks(localStorage,ladderKey):{};}catch{return {};}});
  useEffect(()=>{
    if(!ladderKey||!visibleTasks.length)return;
    try{setTracks(observeLadder(localStorage,ladderKey,visibleTasks.map(task=>({id:task.requestId,step:ladderStepFromRoomTaskLabel(task.label),known:{recorded:task.at}})),Date.now()));}
    catch{/* The list still shows each task's label. */}
  },[ladderKey,visibleTasks]);
  /** After the Mac acknowledged a task: register its 진행 알림 watch when this phone consented (src/RequestLadder.tsx). */
  const watch=useCallback((id:string)=>{void watchRequest(requestAlertsSender(transportRef.current,opsTargetId),{kind:'room',id});},[opsTargetId]);
  return {remember,forget,refresh,watch,tracks,tasks:visibleTasks,supported,error,busy};
}

export function RemoteRoomTaskResults({tasks,error,busy,onRefresh,tracks={}}:{
  tasks:RemoteRoomTask[];error:boolean;busy:boolean;onRefresh:()=>void;tracks?:Readonly<Record<string,LadderTrack>>;
}){
  if(!tasks.length&&!error)return null;
  return <section aria-label="이 휴대폰에서 맡긴 작업" data-testid="remote-room-task-results">
    <h3 className="remote-community-subhead">이 휴대폰에서 맡긴 작업</h3>
    {tasks.map(task=><article className="remote-community-ask" key={task.requestId} data-testid="remote-room-task" data-request-id={task.requestId}>
      <strong>{task.device}</strong> <time dateTime={new Date(task.at).toISOString()}>{phoneDateTime(task.at)}</time>
      <p>{task.label}</p>
      {tracks[task.requestId]&&<RequestLadderView track={tracks[task.requestId]!} receiver={communityDeviceShortName(task.device)} format={(ms:number)=>phoneDateTime(ms)}/>}
      {task.result&&<p className="remote-community-task-result">{task.result}{task.shortened?'…':''}</p>}
      {task.shortened&&<small>전체 결과는 Mac의 아젠투지 대화에서 볼 수 있습니다.</small>}
    </article>)}
    {error&&<p role="status">작업 결과를 확인하지 못했습니다. <button type="button" className="remote-secondary" disabled={busy} onClick={onRefresh}>다시 확인</button></p>}
  </section>;
}
