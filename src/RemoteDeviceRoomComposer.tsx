import {useEffect,useRef} from 'react';
import type {PendingSend} from './agentstozRoomsTimeline';
import {commonMemoryUuid} from './commonMemoryCrypto';
import type {MobileWorkspaceRequest,MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {RemoteRoomTaskResults,useRemoteRoomTasks} from './RemoteRoomTasks';
import {REMOTE_ROOM_POST_ACTION,remoteRoomPostRequest,remoteRoomPostTaskLine,type RemoteRoomPostTask} from './remoteRoomPost';
import {workroomEffortUnsupported} from './workroomEffortView';
import {RequestAlertsSwitch,requestAlertsSender} from './RequestLadderView';

export interface DeviceRoomPostState {
  draft:string;
  revision:number;
  pending:(PendingSend&{revision:number})|null;
  busy:boolean;
  error:string;
  receipt:RemoteRoomPostTask|null;
  olderHost:boolean;
}
export const emptyDeviceRoomPost:DeviceRoomPostState={
  draft:'',revision:0,pending:null,busy:false,error:'',receipt:null,olderHost:false,
};

export function RemoteDeviceRoomComposer({
  target,storageKey,opsTargetId,visible,record,update,transport,
}:{
  target:{ref:string;name:string};
  storageKey:string;
  opsTargetId:string;
  visible:boolean;
  record:DeviceRoomPostState;
  update(reduce:(current:DeviceRoomPostState)=>DeviceRoomPostState):void;
  transport(request:MobileWorkspaceRequest):Promise<MobileWorkspaceResult>;
}){
  const tasks=useRemoteRoomTasks(storageKey?storageKey+'.device.'+target.ref:'',opsTargetId,visible,transport);
  const sending=useRef(false);
  const pendingId=record.pending?.id;
  const recorded=!!pendingId&&tasks.tasks.some(row=>row.requestId===pendingId);
  useEffect(()=>{
    if(record.busy||!recorded||!record.pending)return;
    const pending=record.pending;
    update(current=>current.pending?.id===pending.id
      ?{...current,pending:null,error:'',draft:current.revision===pending.revision?'':current.draft}
      :current);
  },[record.busy,record.pending,recorded,update]);

  const send=async()=>{
    if(!visible||sending.current||record.busy||record.olderHost||recorded)return;
    const pending=record.pending??{id:commonMemoryUuid(),text:record.draft.trim(),revision:record.revision};
    if(!pending.text)return;
    const postId=pending.id;
    let workspace:MobileWorkspaceRequest['workspace'];
    try{
      workspace={action:REMOTE_ROOM_POST_ACTION,...remoteRoomPostRequest({postId,text:pending.text,postMode:'task',deviceRef:target.ref})};
    }catch{
      update(current=>({...current,error:'글이 너무 길거나 올바르지 않습니다.'}));
      return;
    }
    sending.current=true;
    update(current=>({...current,pending,busy:true,error:''}));
    tasks.remember(postId);
    try{
      const reply=await transport({operation:'workspace',requestId:commonMemoryUuid(),targetId:opsTargetId,workspace});
      const receipt=reply.roomPost;
      if(reply.action!==REMOTE_ROOM_POST_ACTION||receipt?.requestId!==postId)throw Error('받은 작업 영수증이 원래 요청과 다릅니다.');
      update(current=>current.pending?.id===postId
        ?{...current,pending:null,busy:false,receipt,draft:current.revision===pending.revision?'':current.draft}
        :current);
      tasks.watch(postId);
    }catch(error){
      const olderHost=workroomEffortUnsupported(error);
      const message=olderHost?'연결한 Mac을 업데이트하면 이 방에서 바로 보낼 수 있습니다.'
        :error instanceof Error?error.message:'작업을 보냈는지 확인하지 못했습니다.';
      const refused=olderHost||message.endsWith('보내지 않았습니다.');
      if(refused)tasks.forget(postId);
      update(current=>current.pending?.id===postId
        ?{...current,pending:refused?null:pending,busy:false,error:message,olderHost}
        :current);
    }finally{sending.current=false;}
  };

  const unlistedReceipt=record.receipt&&!tasks.tasks.some(task=>task.requestId===record.receipt?.requestId)?record.receipt:null;
  return <>
    <RemoteRoomTaskResults tasks={tasks.tasks} tracks={tasks.tracks} error={tasks.error} busy={tasks.busy} onRefresh={()=>void tasks.refresh()}/>
    <div className="remote-community-ask-compose" data-testid="remote-device-room-compose">
      <textarea className="remote-community-ask-draft" data-testid="remote-device-room-draft" aria-label={`${target.name}에 맡길 작업`}
        rows={3} placeholder="이 기기에 맡길 일을 적으세요" value={record.draft} disabled={record.busy}
        onChange={event=>{
          const draft=event.target.value;
          update(current=>({...current,draft,revision:current.revision+1}));
        }}/>
      <RequestAlertsSwitch send={requestAlertsSender(transport,opsTargetId)}/>
      {record.error&&<p className="remote-community-error" role="alert" data-testid="remote-device-room-send-error">{record.error}</p>}
      {unlistedReceipt&&<p className="remote-community-ask-task" role="status" data-testid="remote-device-room-receipt"
        data-request-id={unlistedReceipt.requestId}>{remoteRoomPostTaskLine(unlistedReceipt)}</p>}
      {pendingId&&!record.busy?<div className="remote-community-room-actions">
        <button type="button" className="remote-primary" data-testid="remote-device-room-send" onClick={()=>void tasks.refresh(pendingId)}
          disabled={!visible||tasks.busy||tasks.supported===false}>{tasks.busy?'확인 중…':'전송 상태 확인'}</button>
        <button type="button" className="remote-secondary" data-testid="remote-device-room-resend" onClick={()=>void send()}
          disabled={!visible||recorded}>같은 요청 다시 보내기</button>
      </div>:<button type="button" className="remote-primary" data-testid="remote-device-room-send" onClick={()=>void send()}
        disabled={!visible||!record.draft.trim()||record.busy||record.olderHost}>{record.busy?'보내는 중…':'보내기'}</button>}
    </div>
  </>;
}
