import {useEffect,useState} from 'react';
import {communityWorkroomTransport,loadCommunityRemoteProjects} from './agentDialogueControlClient';
import {platformName,type AgentstozRoom} from './agentstozRooms';
import {startRoomPoll} from './agentstozRoomsTimeline';
import {requestAgentstozRoomsAction} from './agentstozRoomsWindow';
import {communityMessagePreview} from './communityMessageView';
import type {WorkroomTransport} from './WorkroomSessionFooter';
import type {WorkroomThreadMessage,WorkroomThreadSummary} from './workroomThreadProtocol';

const DEVICE_LIMIT=8;
const PROJECT_LIMIT=12;
const LIST_PAGES=2;
const DETAIL_LIMIT=12;
const POLL_MS=45_000;
type Device=AgentstozRoom&{endpointId:string};
type Question={targetId:string;threadId:string;participantTargetId?:string;sessionId:string|null;title:string;text:string;at:string};
type DeviceQuestions={rows:Question[];incomplete:boolean;unavailable:boolean};
const unavailable:DeviceQuestions={rows:[],incomplete:false,unavailable:true};
// All Room can unmount while a remote read settles. A new observation waits for that one call.
const deviceReads=new Map<string,Promise<DeviceQuestions>>();

function questions(thread:WorkroomThreadSummary,messages:WorkroomThreadMessage[],targetId:string):Question[]{
  if(thread.execution||thread.state==='closed')return [];
  const members=thread.participants??[{targetId,state:thread.state,sessionId:thread.sessionId,label:thread.title}];
  return members.flatMap(member=>{
    if(member.state!=='needs-answer')return [];
    const message=messages.findLast(m=>m.kind==='question'&&(!thread.participants||m.targetId===member.targetId));
    if(messages.some(m=>m.role==='system'&&m.kind==='notice'&&m.id===`exit_${member.sessionId}`&&m.seq>(message?.seq??0)))return [];
    return [{targetId,threadId:thread.id,sessionId:member.sessionId,title:thread.participants?`${thread.title} · ${member.label}`:thread.title,
      text:message?.text??'',at:message?.at??thread.updatedAt,...(thread.participants?{participantTargetId:member.targetId}:{})}];
  });
}

async function scanQuestions(endpointId:string,signal:AbortSignal):Promise<DeviceQuestions>{
  signal.throwIfAborted();
  const {projects}=await loadCommunityRemoteProjects(endpointId);
  const transport=communityWorkroomTransport(endpointId);
  const workroom:WorkroomTransport=request=>{signal.throwIfAborted();return transport(request);};
  const targets=[...new Set(projects.map(project=>project.targetId))];
  const seen=new Set<string>(),rows:Question[]=[];
  let incomplete=targets.length>PROJECT_LIMIT,checkFailed=false,pendingOnly=true,details=0;
  for(const targetId of targets.slice(0,PROJECT_LIMIT)){
    if(details===DETAIL_LIMIT){incomplete=true;break;}
    let beforeThreadId:string|undefined;
    try{
      for(let page=0;page<LIST_PAGES;page++){
        const list=(filtered:boolean)=>workroom({operation:'workspace',requestId:crypto.randomUUID(),targetId,workspace:{
          action:'workroom.threads.list',thread:{...(filtered?{pendingOnly:true as const}:{}),...(beforeThreadId?{beforeThreadId}:{})}}});
        const result=await list(pendingOnly).catch(error=>{
          // Previous hosts validate their exact request shape. Fall back only on that refusal.
          if(!pendingOnly||!(error instanceof Error)||error.message!=='커뮤니티 작업 스레드 형식을 확인하세요.')throw error;
          pendingOnly=false;
          return list(false);
        });
        if(result.action!=='workroom.threads.list'||!result.threads?.threads)throw Error('업무 목록 응답을 확인할 수 없습니다.');
        for(const thread of result.threads.threads){
          const pending=thread.state!=='closed'&&(thread.participants?.some(p=>p.state==='needs-answer')??(thread.state==='needs-answer'));
          if(!pending||thread.execution||seen.has(thread.id))continue;
          if(details===DETAIL_LIMIT){incomplete=true;break;}
          details++;
          try{
            const detail=await workroom({operation:'workspace',requestId:crypto.randomUUID(),targetId,workspace:{
              action:'workroom.threads.read',thread:{threadId:thread.id}}});
            if(detail.action!=='workroom.threads.read'||detail.threads?.thread?.id!==thread.id||!detail.threads.messages)throw Error('업무 응답을 확인할 수 없습니다.');
            seen.add(thread.id);
            rows.push(...questions(detail.threads.thread,detail.threads.messages,targetId));
          }catch{signal.throwIfAborted();checkFailed=true;}
        }
        beforeThreadId=result.threads.nextThreadId??undefined;
        if(!beforeThreadId||details===DETAIL_LIMIT)break;
      }
      if(beforeThreadId)incomplete=true;
    }catch{signal.throwIfAborted();checkFailed=true;}
  }
  rows.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
  return {rows,incomplete,unavailable:checkFailed};
}

async function readQuestions(endpointId:string,signal:AbortSignal):Promise<DeviceQuestions>{
  for(let previous=deviceReads.get(endpointId);previous;previous=deviceReads.get(endpointId)){
    await previous.catch(()=>undefined);
    signal.throwIfAborted();
  }
  signal.throwIfAborted();
  const current=scanQuestions(endpointId,signal);
  deviceReads.set(endpointId,current);
  try{return await current;}
  finally{if(deviceReads.get(endpointId)===current)deviceReads.delete(endpointId);}
}

export function RoomPendingQuestions({rooms,visible}:{rooms:readonly AgentstozRoom[];visible:boolean}){
  const devices=rooms.filter((room):room is Device=>room.kind==='device'&&room.status!=='left'&&!!room.endpointId);
  const [refresh,setRefresh]=useState(0);
  if(!devices.length)return null;
  return <section className="rooms-pending" aria-labelledby="rooms-pending-title" data-testid="rooms-pending-questions">
    <header className="rooms-pending__head"><div><h3 id="rooms-pending-title">내 답변이 필요한 질문</h3>
      <p className="rooms-hint">이 기기에서 맡긴 다른 기기의 업무</p></div>
      <button type="button" className="rooms-button" data-testid="rooms-pending-refresh" onClick={()=>setRefresh(n=>n+1)}>다시 확인</button>
    </header>
    <div className="rooms-pending__body">
      {devices.slice(0,DEVICE_LIMIT).map(device=><PendingDevice key={device.endpointId} device={device} visible={visible} refresh={refresh}/>)}
      {devices.length>DEVICE_LIMIT&&<p className="rooms-hint">나머지 {devices.length-DEVICE_LIMIT}대의 질문은 각 기기의 업무 스레드에서 확인하세요.</p>}
    </div>
  </section>;
}

function PendingDevice({device,visible,refresh}:{device:Device;visible:boolean;refresh:number}){
  const [data,setData]=useState<DeviceQuestions|null>(null),[opening,setOpening]=useState(false),[notice,setNotice]=useState('');
  const {endpointId}=device;
  useEffect(()=>{
    if(!visible)return;
    const controller=new AbortController();
    const stop=startRoomPoll(async()=>{
      const result=await readQuestions(endpointId,controller.signal).catch(()=>unavailable);
      if(!controller.signal.aborted)setData(result);
      return !result.unavailable;
    },POLL_MS);
    return()=>{controller.abort();stop();};
  },[endpointId,visible,refresh]);
  const open=async(row:Question)=>{
    if(!row.sessionId)return;
    setOpening(true);setNotice('');
    try{await requestAgentstozRoomsAction({kind:'thread-workroom',key:endpointId,targetId:row.targetId,threadId:row.threadId,sessionId:row.sessionId,
      ...(row.participantTargetId?{participantTargetId:row.participantTargetId}:{})});}
    catch(error){setNotice(error instanceof Error?error.message:'워크룸을 열지 못했습니다.');}
    finally{setOpening(false);}
  };
  // A device that cannot take OPS work yet (Windows) can still have workroom threads, so it is read like any other. When that
  // read fails, the plain reason is the platform, not an error (2026-11-28 real-app check: 2호 read 「질문을 확인하지 못했습니다」).
  const notReceiving=device.status==='preparing';
  const status=!data?'질문 확인 중…':data.unavailable?(notReceiving?`${platformName(device.platform)} 질문은 아직 여기서 읽지 못합니다 · 그 기기 화면에서 확인하세요.`:'질문을 확인하지 못했습니다.'):data.incomplete?'더 많은 질문은 업무 스레드에서 확인하세요.':'기다리는 질문이 없습니다.';
  return <div className="rooms-pending__device">
    {data?.rows.map(row=>{
      const {preview,folded}=communityMessagePreview(row.text);
      return <article key={`${row.threadId}:${row.participantTargetId??''}`} className="rooms-thread" data-testid="rooms-pending-question" data-endpoint={endpointId} data-thread={row.threadId}>
      <header className="rooms-thread__head"><strong>{device.name}</strong><span className="rooms-reply__meta">{row.title}</span></header>
      <p className="rooms-text">{preview||'질문 내용은 워크룸에서 확인하세요.'}</p>
      {folded&&<details className="rooms-pending__full"><summary>질문 전문 보기</summary><p className="rooms-text">{row.text}</p></details>}
      {row.sessionId?<button type="button" className="rooms-button" data-testid="rooms-pending-workroom" aria-label={`${device.name} ${row.title} 워크룸 열기`}
        disabled={opening} onClick={()=>void open(row)}>워크룸 열기</button>:<p className="rooms-hint">열 수 있는 워크룸 세션이 없습니다.</p>}
    </article>;})}
    {(!data||!data.rows.length||data.unavailable||data.incomplete)&&<p className="rooms-hint" data-testid="rooms-pending-status" data-endpoint={endpointId}
      data-state={data?.unavailable&&notReceiving?'not-receiving':undefined} role="status"><strong>{device.name}</strong> · {status}</p>}
    {notice&&<p className="rooms-hint rooms-hint--error" role="alert">{notice}</p>}
  </div>;
}
