import {useEffect, useRef, useState} from 'react';
import {RemoteCheckedTime, phoneCheckedAtWords} from './RemoteCheckedTime';
import {RefreshCw} from 'lucide-react';
import {AI_TERMINAL_ACTIVITY_FEATURE, AI_TERMINAL_UNKNOWN_REQUEST_ERROR, type AiTerminalActivityEntry, type AiTerminalRequest, type AiTerminalResponse, type AiTerminalSummary} from './aiTerminalProtocol';
import {commonMemoryUuid} from './commonMemoryCrypto';
import {phoneDateTime} from './phoneTime';
import {SCREEN_LOCK_STALE_LIST} from './remoteControlScreenText';
import {workroomSessionLabels} from './workroomSessionLabel';
import {REMOTE_ACTIVITY_HOT_MS, REMOTE_ACTIVITY_IDLE_MS, acknowledgeRemoteActivity, orderRemoteSessions, remoteActivityHot,
  remoteActivityListStale, remoteActivityPresentation, remoteActivityRowName} from './remoteWorkroomActivity';
import {useRemoteActivityAcks} from './useRemoteWorkroomActivity';
import {useHeldRowOrder} from './useHeldRowOrder';

/** `probe`: ask the list with `capabilities` once; `legacy`: a Mac that refused that key; `plain`: no activity feature. */
type Mode = 'probe' | 'legacy' | 'plain' | 'activity';

/**
 * The selected Mac only. Without terminal-activity-v1 the list is a read, never evidence that an AI is responding, and
 * every row reads 「실행 중」. With it, one snapshot replaces the 30 s list poll (the list is read again only when the
 * snapshot's sessions differ from it), and the look comes every 5 s only while a session needs an answer or works.
 * One request at a time, none while the page is hidden. Opening a finished session acknowledges it on this phone only.
 */
export function RemoteWorkroomFeed({host,hostName,online,locked=false,ready,projects,transport,onOpen,onOpenAll,onOpenScreen}:{
  host:string;hostName:string;online:boolean;
  /** Face ID due on the selected Screen-registered Mac: said in the lock's words, not as a lost connection. */
  locked?:boolean;
  ready:boolean;projects:readonly {controlId:string;name:string}[];
  transport:(request:AiTerminalRequest)=>Promise<AiTerminalResponse>;
  /** `needsAnswer`: the row read 「응답 필요」 — the Workroom then lands on the answer keys. */
  onOpen:(session:AiTerminalSummary,needsAnswer:boolean)=>void;onOpenAll:()=>void;onOpenScreen?:()=>void;
}) {
  const [snapshot,setSnapshot]=useState<{host:string;sessions:AiTerminalSummary[];at:number}|null>(null);
  const [activity,setActivity]=useState<{host:string;entries:Map<string,AiTerminalActivityEntry>;at:number}|null>(null);
  const acks=useRemoteActivityAcks(host);
  const [error,setError]=useState('');const [busy,setBusy]=useState(false);
  const transportRef=useRef(transport);transportRef.current=transport;
  const sequence=useRef(0),inFlight=useRef(false),mode=useRef<Mode>('probe'),hot=useRef(false);
  const listedAt=useRef(0),activityAt=useRef(0),listedRunning=useRef<string[]|null>(null);
  const readRef=useRef<(force?:boolean)=>void>(()=>{});
  readRef.current=(force=false)=>{
    if(!host||!online||!ready||inFlight.current||document.hidden)return;
    const request=++sequence.current;inFlight.current=true;setBusy(true);setError('');
    const current=()=>sequence.current===request;
    const finish=()=>{if(current()){inFlight.current=false;setBusy(false);}};
    const list=async()=>{
      let result:AiTerminalResponse;
      try{result=await transportRef.current({operation:'list',requestId:commonMemoryUuid(),...(mode.current==='probe'?{capabilities:true}:{})} as AiTerminalRequest);}
      catch(cause){
        // A Mac that predates `capabilities` refuses the key: it is read plainly from now on (a read, so asking again is safe).
        if(mode.current!=='probe'||!(cause instanceof Error)||cause.message!==AI_TERMINAL_UNKNOWN_REQUEST_ERROR)throw cause;
        mode.current='legacy';result=await transportRef.current({operation:'list',requestId:commonMemoryUuid()} as AiTerminalRequest);
      }
      if(!Array.isArray(result.sessions))throw Error('목록 없음');
      if(mode.current==='probe')mode.current=result.features?.includes(AI_TERMINAL_ACTIVITY_FEATURE)?'activity':'plain';
      if(!current())return false;
      const running=result.sessions.filter(s=>s.state==='running');
      listedAt.current=Date.now();listedRunning.current=running.map(s=>s.id);
      setSnapshot({host,sessions:running,at:Date.now()});
      return true;
    };
    const look=async()=>{
      let result:AiTerminalResponse;
      try{result=await transportRef.current({operation:'activity',requestId:commonMemoryUuid(),waitMs:0} as AiTerminalRequest);}
      catch(cause){
        // The Mac stopped knowing it (an older build reinstalled): back to the list alone.
        if(cause instanceof Error&&cause.message===AI_TERMINAL_UNKNOWN_REQUEST_ERROR){mode.current='plain';hot.current=false;if(current())setActivity(null);return 'downgraded' as const;}
        throw cause;
      }
      if(!Array.isArray(result.activity))throw Error('상태 없음');
      if(!current())return 'late' as const;
      activityAt.current=Date.now();hot.current=remoteActivityHot(result.activity);
      setActivity({host,entries:new Map(result.activity.map(entry=>[entry.sessionId,entry])),at:Date.now()});
      return remoteActivityListStale(listedRunning.current??[],result.activity)?'stale' as const:'fresh' as const;
    };
    Promise.resolve().then(async()=>{
      if(mode.current!=='activity'||listedRunning.current===null||force){
        if(!await list())return;
        // The first look after a list: the rows get their states without waiting for the next tick.
        if(mode.current==='activity'&&Date.now()-activityAt.current>2_000)await look();
        return;
      }
      const seen=await look();
      // A session started or ended since the list: read the list once (never in a loop — the list is at most every 4 s).
      if(seen==='stale'&&Date.now()-listedAt.current>4_000)await list();
    }).catch(()=>{if(current())setError(mode.current==='activity'?'작업 세션 상태를 확인하지 못했습니다.':'작업 세션을 확인하지 못했습니다.');})
      .finally(finish);
  };
  useEffect(()=>{
    sequence.current++;inFlight.current=false;setBusy(false);setError('');
    mode.current='probe';hot.current=false;listedRunning.current=null;listedAt.current=0;activityAt.current=0;
    if(host&&online&&ready)readRef.current();
    const onVisible=()=>{if(document.visibilityState==='visible')readRef.current();};
    document.addEventListener('visibilitychange',onVisible);
    const timer=setInterval(()=>readRef.current(),REMOTE_ACTIVITY_IDLE_MS);
    // Sooner only while a session needs an answer or works (the idle cost stays the old list poll's).
    const hotTimer=setInterval(()=>{if(hot.current)readRef.current();},REMOTE_ACTIVITY_HOT_MS);
    return()=>{sequence.current++;inFlight.current=false;clearInterval(timer);clearInterval(hotTimer);document.removeEventListener('visibilitychange',onVisible);};
  },[host,online,ready]);
  const current=snapshot?.host===host?snapshot:null,names=new Map(projects.map(p=>[p.controlId,p.name]));
  const states=activity?.host===host?activity:null;
  const visible=(current?.sessions??[]).filter(s=>names.has(s.targetId));
  // A finger on the list keeps the rows where they are (a 5 s look must not move the row it aims at).
  const held=useHeldRowOrder(states?orderRemoteSessions(visible,states.entries,acks):visible);
  if(!host)return null;
  const sessions=held.rows;
  const labels=workroomSessionLabels(visible,id=>names.get(id));
  const stale=!online||!!error;
  const open=(session:AiTerminalSummary)=>{
    const entry=states?.entries.get(session.id);
    // This phone only: never sent to the Mac (a remote read is not the Mac's `seen`).
    if(entry?.state==='turn-finished')acknowledgeRemoteActivity(host,session.id,entry.since);
    onOpen(session,entry?.state==='needs-answer');
  };
  return <section className="workspace-workroom-feed" aria-label="실행 중인 작업 세션" data-testid="remote-workroom-feed" data-activity={states?'':undefined} {...held.handlers}>
    <div className="workspace-workroom-feed__head"><div><h2>작업 세션 <span>{current?sessions.length:''}</span></h2><small>{hostName||'연결한 Mac'}{current&&<> · <RemoteCheckedTime at={states?.at??current.at}/></>}</small></div>
      <button type="button" className="workspace-workroom-feed__refresh" aria-label="작업 세션 새로고침" disabled={!online||!ready||busy} onClick={()=>readRef.current(true)}><RefreshCw aria-hidden="true"/></button></div>
    <p className="workspace-workroom-feed__note">{states?'Mac이 판단한 상태입니다 · 완료 표시는 이 휴대폰에서 세션을 열면 사라집니다':'불러온 프로젝트의 실행 중인 세션입니다 · AI가 응답 중인지와는 다를 수 있습니다'}</p>
    {stale&&<p role="status" className="workspace-workroom-feed__status">{locked?SCREEN_LOCK_STALE_LIST:!online?'연결이 끊겼습니다.':error}{current?` ${phoneCheckedAtWords(states?.at??current.at)}에 확인한 ${states?'상태':'목록'}입니다.`:''}</p>}
    {!ready&&online&&<><p className="workspace-workroom-feed__status" role="status">프로젝트 목록을 확인한 뒤 작업 세션을 불러옵니다.</p><button type="button" className="workspace-workroom-feed__all" onClick={onOpenAll}>워크룸에서 확인</button></>}
    {!current&&ready&&online&&!error&&<p className="workspace-workroom-feed__status" role="status">작업 세션을 확인하고 있습니다…</p>}
    {current&&sessions.length===0&&<p className="workspace-workroom-feed__status">확인된 실행 중인 작업 세션이 없습니다.</p>}
    {sessions.slice(0,4).map(s=>{
      const shown=states?remoteActivityPresentation(s,states.entries.get(s.id),acks):null,label=labels.get(s.id)??s.agent,started=phoneDateTime(s.createdAt);
      const state=shown?.label??'실행 중';
      return <button type="button" className="workspace-workroom-feed__row" key={s.id} data-session-id={s.id} data-tone={shown?.tone??'unknown'} disabled={!online||!ready} onClick={()=>open(s)} aria-label={remoteActivityRowName(label,state,started)}>
        <span className="workspace-workroom-feed__dot" data-tone={shown?.tone??'unknown'} aria-hidden="true"/><span><strong>{label}</strong><small>{state} · {started} 시작</small></span><span aria-hidden="true">›</span>
      </button>;
    })}
    {sessions.length>4&&<button type="button" className="workspace-workroom-feed__all" onClick={onOpenAll}>전체 작업 세션 보기 · {sessions.length}개</button>}
    {onOpenScreen&&<div className="workspace-workroom-feed__screen"><p>다른 AI 앱은 Mac 화면에서 확인할 수 있습니다.</p><button type="button" className="workspace-workroom-feed__all" onClick={onOpenScreen}>Mac 화면 보기</button><small>화면을 볼 Mac을 선택합니다.</small></div>}
  </section>;
}
