import {useCallback,useEffect,useRef,useState} from 'react';
import {communityControlRequest,communityWorkroomTransport} from './agentDialogueControlClient';
import {requestAgentstozRoomsAction} from './agentstozRoomsWindow';
import {openAgentstozThreadsWindow} from './agentstozThreadsWindow';
import {OPS_ROOM_THREAD_LINK_POLL_MS,OPS_ROOM_THREAD_READ_MS,opsRoomThreadLinks,opsRoomThreadLive,opsRoomThreadMessageLabel,opsRoomThreadNativeQuestion,opsRoomThreadPreview,
  opsRoomThreadReplyable,type OpsRoomThreadLinks} from './opsRoomThreadModel';
import type {OpsThreadLink} from './opsRequestProtocol';
import {normalizeWorkroomThreadResult,workroomThreadStateLabel,workroomThreadText,type WorkroomThreadMessage,type WorkroomThreadSummary} from './workroomThreadProtocol';

const errorText=(e:unknown)=>e instanceof Error?e.message:String(e);

/** Repeats `task` every `ms` while `enabled`, never two at once. */
function useRepeat(task:()=>Promise<void>,ms:number,enabled:boolean){
  const latest=useRef(task);latest.current=task;
  useEffect(()=>{
    if(!enabled)return;
    let stopped=false,timer:ReturnType<typeof setTimeout>|null=null;
    const run=async()=>{try{await latest.current();}catch{/* each task shows its own error */}if(!stopped)timer=setTimeout(run,ms);};
    timer=setTimeout(run,ms);
    return()=>{stopped=true;if(timer)clearTimeout(timer);};
  },[ms,enabled]);
}

/**
 * The 업무 스레드 the other Mac's OPS opened for one task of this room (src/opsRoomThreadModel.ts). Reads only; a reply goes
 * through the thread's own route, exactly as the 업무 스레드 window sends it.
 */
export function OpsRequestThreads({endpointId,deviceName,requestId,auto,growing,visible}:{endpointId:string;deviceName:string;requestId:string;auto:boolean;growing:boolean;visible:boolean}){
  const [links,setLinks]=useState<OpsRoomThreadLinks|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState('');
  const asked=useRef(false);
  const load=useCallback(async()=>{
    setLoading(true);
    try{
      const value=await communityControlRequest({operation:'ops-action',request:{operation:'threads',endpointId,requestId}});
      const next=opsRoomThreadLinks(value,requestId);
      setLinks(prior=>JSON.stringify(prior)===JSON.stringify(next)?prior:next);setError('');
    }catch(e){setError(`업무 스레드를 확인하지 못했습니다. ${errorText(e)}`);}
    finally{setLoading(false);}
  },[endpointId,requestId]);
  useEffect(()=>{if(auto&&visible&&!asked.current){asked.current=true;void load();}},[auto,visible,load]);
  // The worker may still open a thread; once it has finished one read is enough.
  useRepeat(load,OPS_ROOM_THREAD_LINK_POLL_MS,auto&&visible&&growing);

  if(!links)return <div className="rooms-threads" data-testid="rooms-request-threads" data-request={requestId}>
    {!auto&&<button type="button" className="rooms-button" disabled={loading} data-testid="rooms-request-threads-load" onClick={()=>{asked.current=true;void load();}}>
      {loading?'확인 중…':'업무 스레드 확인'}</button>}
    {auto&&loading&&<p className="rooms-reply__meta">업무 스레드를 확인하고 있습니다…</p>}
    {error&&<p className="rooms-hint rooms-hint--error" role="alert" data-testid="rooms-request-threads-error">{error}</p>}
  </div>;
  if(!links.threads.length){
    // Nothing to show is the common case (a question, or an older Mac); say it only when someone asked.
    return asked.current&&!auto?<p className="rooms-reply__meta" data-testid="rooms-request-threads-none">
      {links.supported?'이 작업으로 열린 업무 스레드가 없습니다.':'상대 기기의 AgentsToZ가 업무 스레드 연결을 아직 지원하지 않습니다.'}</p>:null;
  }
  return <div className="rooms-threads" data-testid="rooms-request-threads" data-request={requestId}>
    <p className="rooms-reply__label">이 작업을 이어서 하는 업무 스레드</p>
    <p className="rooms-hint">프로젝트의 실제 진행과 결과는 아래 업무 스레드에서 확인할 수 있습니다.</p>
    {links.threads.map(link=><OpsThreadCard key={link.threadId} endpointId={endpointId} deviceName={deviceName} link={link} visible={visible}/>)}
    {error&&<p className="rooms-hint rooms-hint--error" role="alert" data-testid="rooms-request-threads-error">{error}</p>}
  </div>;
}

function OpsThreadCard({endpointId,deviceName,link,visible}:{endpointId:string;deviceName:string;link:OpsThreadLink;visible:boolean}){
  const [thread,setThread]=useState<WorkroomThreadSummary|null>(null),[messages,setMessages]=useState<WorkroomThreadMessage[]>([]);
  const [error,setError]=useState(''),[draft,setDraft]=useState(''),[sending,setSending]=useState(false),[notice,setNotice]=useState('');
  const pending=useRef<{id:string;text:string}|null>(null),alive=useRef(true);
  useEffect(()=>()=>{alive.current=false;},[]);
  const call=useCallback(async(action:'workroom.threads.read'|'workroom.threads.reply',input:Record<string,unknown>,requestId:string=crypto.randomUUID())=>{
    const reply=await communityWorkroomTransport(endpointId)({operation:'workspace',requestId,targetId:link.targetId,workspace:{action,thread:input}} as any);
    const value=normalizeWorkroomThreadResult((reply as {threads?:unknown}).threads,action);
    if(value.refusal&&value.refusal.requestId!==requestId||value.thread&&value.thread.id!==link.threadId)throw Error('요청한 업무 스레드의 응답이 아닙니다.');
    return value;
  },[endpointId,link.targetId,link.threadId]);
  const read=useCallback(async()=>{
    try{
      const value=await call('workroom.threads.read',{threadId:link.threadId});if(!alive.current)return;
      if(value.thread)setThread(value.thread);if(value.messages)setMessages(value.messages);setError('');
    }catch(e){if(alive.current)setError(`읽지 못했습니다. ${errorText(e)}`);}
  },[call,link.threadId]);
  useEffect(()=>{if(visible)void read();},[visible,read]);
  useRepeat(read,OPS_ROOM_THREAD_READ_MS,visible&&(!thread||opsRoomThreadLive(thread.state)));

  const send=async()=>{
    if(!thread)return;
    let text:string;try{text=workroomThreadText(draft);}catch(e){setNotice(errorText(e));return;}
    // The same draft keeps its ID: pressing again after an unknown outcome never answers twice.
    const id:string=pending.current&&pending.current.text===text?pending.current.id:crypto.randomUUID();pending.current={id,text};
    setSending(true);setNotice('');
    try{
      const value=await call('workroom.threads.reply',{threadId:link.threadId,text,expectedRevision:thread.revision},id);
      if(value.refusal){setNotice(value.refusal.message);pending.current=null;}
      else{pending.current=null;setDraft('');if(value.thread)setThread(value.thread);if(value.messages)setMessages(value.messages);}
    }catch(e){setNotice(`보냈는지 확인하지 못했습니다. 그대로 다시 누르면 같은 답변으로 보냅니다. ${errorText(e)}`);}
    finally{if(alive.current)setSending(false);}
    void read();
  };
  const open=()=>{setNotice('');void openAgentstozThreadsWindow().catch(e=>setNotice(errorText(e)));};
  // The same hand-off as the room's 「작업 세션 보기」: the main window's Workroom switches to that Mac.
  const openDevice=()=>{setNotice('');void requestAgentstozRoomsAction({kind:'device-workroom',key:endpointId}).catch(e=>setNotice(errorText(e)));};
  const preview=opsRoomThreadPreview(messages),native=!!thread&&opsRoomThreadNativeQuestion(thread,messages);
  return <article className="rooms-thread" data-testid="rooms-thread" data-thread={link.threadId} data-state={thread?.state??'loading'}>
    <header className="rooms-thread__head">
      <strong>{link.label}</strong>
      <span className="rooms-reply__meta" data-testid="rooms-thread-state">{thread?workroomThreadStateLabel(thread.state):'읽는 중…'}</span>
    </header>
    {preview.length>0&&<ol className="rooms-thread__messages">
      {preview.map(m=><li key={m.id} data-kind={m.kind}><span className="rooms-thread__kind">{opsRoomThreadMessageLabel(m)}</span>
        <p className="rooms-text">{m.text}</p></li>)}
    </ol>}
    {error&&<p className="rooms-hint rooms-hint--error" role="alert" data-testid="rooms-thread-error">{error}</p>}
    {native&&<p className="rooms-reply__note" role="status" data-testid="rooms-thread-native">
      {deviceName}의 CLI가 위 선택 화면에서 기다립니다. 글로는 답할 수 없는 화면이라, 「{deviceName} 워크룸 열기」로 본창에서 그 기기 워크룸을 열고
      「{link.label}」 세션 화면에서 고르세요.</p>}
    {thread&&!native&&opsRoomThreadReplyable(thread.state)&&<div className="rooms-thread__reply">
      <textarea aria-label={`${link.label} 업무 스레드에 답하기`} data-testid="rooms-thread-reply" value={draft} rows={2}
        placeholder={thread.state==='needs-answer'?'질문에 답하세요':'이 업무에 덧붙일 말을 적으세요'} onChange={e=>setDraft(e.target.value)}/>
      <div className="rooms-reply__actions">
        <button type="button" className="rooms-button" disabled={sending||!draft.trim()} data-testid="rooms-thread-send" onClick={()=>void send()}>{sending?'보내는 중…':'답하기'}</button>
        <button type="button" className="rooms-button" data-testid="rooms-thread-open" onClick={open}>업무 스레드 창에서 열기</button>
      </div>
    </div>}
    {thread&&(native||!opsRoomThreadReplyable(thread.state))&&<div className="rooms-reply__actions">
      {native&&<button type="button" className="rooms-button" data-testid="rooms-thread-device-workroom" onClick={openDevice}>{deviceName} 워크룸 열기</button>}
      <button type="button" className="rooms-button" data-testid="rooms-thread-open" onClick={open}>업무 스레드 창에서 열기</button></div>}
    {notice&&<p className="rooms-reply__note" role="status" data-testid="rooms-thread-notice">{notice}</p>}
  </article>;
}
