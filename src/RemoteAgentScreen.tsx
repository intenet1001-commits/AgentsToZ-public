import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {ChevronLeft, ChevronRight, Monitor, RefreshCw, TerminalSquare} from 'lucide-react';
import type {MobileWorkspaceRequest, MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import type {TerminalSendOptions} from './remoteControlRelayController';
import {commonMemoryUuid} from './commonMemoryCrypto';
import {phoneDateTime} from './phoneTime';
import {SCREEN_LOCK_STALE_LIST} from './remoteControlScreenText';
import {
  MOBILE_AGENTS_PERMISSION, MOBILE_AGENT_LABEL, MOBILE_AGENT_SCREEN_ACTION, MOBILE_AGENT_SCREEN_TEXT, MOBILE_AGENT_SURFACE_LABEL,
  mobileAgentStatusLabel, type MobileAgentRow, type MobileAgentScreenResult,
} from './mobileAgents';

/** How often the open view looks again, while it is shown and both ends are online. */
export const AGENT_SCREEN_REFRESH_MS = 3_000;
// Keep the two-minute host ref usable without asking a desktop app for a text preview on every tick.
const NO_PREVIEW_REFRESH_MS = 75_000;
/** A horizontal move at least this long (and clearly more sideways than up or down) switches the agent. */
export const AGENT_SCREEN_SWIPE_PX = 60;

/** Which way a finished pointer move switches: -1 previous, 1 next, 0 none. A vertical scroll never switches. */
export function agentScreenSwipe(dx:number,dy:number):-1|0|1 {
  if(Math.abs(dx)<AGENT_SCREEN_SWIPE_PX||Math.abs(dx)<Math.abs(dy)*1.5)return 0;
  return dx<0?1:-1;
}

/** 「에이전트 화면」 (P1, 2026-11-23): one agent at a time over the whole phone screen, like Orca's Agents view — its newest
 *  terminal rows as text, refreshed every 3 seconds while shown, and ‹ › or a sideways swipe to the next agent in the list.
 *  It only reads (`agents.screen`); continuing a Workroom and 「Mac 화면으로 보기」 are the list's own presses. */
export function RemoteAgentScreen({rows,index,hostName,online,locked=false,transport,onIndex,onClose,onOpen,opening,onStale,onUnsupported,isOlderMac}:{
  rows:readonly MobileAgentRow[];index:number;hostName:string;online:boolean;
  /** Face ID due on a Screen-registered Mac: the kept screen says the lock, not a lost connection. */
  locked?:boolean;
  transport:(request:MobileWorkspaceRequest,options?:TerminalSendOptions)=>Promise<MobileWorkspaceResult>;
  onIndex:(index:number)=>void;onClose:()=>void;
  /** The list's own press of this row (Workroom on the phone, or bring forward + Viewer). */
  onOpen:(row:MobileAgentRow)=>void;
  /** The list's status line for a press of this row, if any. */
  opening:{text:string;sending:boolean}|null;
  /** The ref is no longer good: the list reads again (and this view follows the same agent when it is still there). */
  onStale:()=>void;
  /** The Mac does not know `agents.screen`: the list closes this view and keeps today's press. */
  onUnsupported:(row:MobileAgentRow)=>void;
  isOlderMac:(cause:unknown)=>boolean;
}) {
  const row=rows[index]??null;
  const [shots,setShots]=useState<Record<string,MobileAgentScreenResult>>({});
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const transportRef=useRef(transport);transportRef.current=transport;
  const rowRef=useRef(row);rowRef.current=row;
  const callbacks=useRef({onStale,onUnsupported,isOlderMac});callbacks.current={onStale,onUnsupported,isOlderMac};
  const inFlight=useRef(false),sequence=useRef(0);
  const noPreviewUntil=useRef<{ref:string;at:number}|null>(null);
  const scroller=useRef<HTMLDivElement|null>(null),stick=useRef(true);
  const ref=row?.ref??'',kind=row?.kind??'external';
  const onCloseRef=useRef(onClose);onCloseRef.current=onClose;

  const readRef=useRef<(pressed?:boolean)=>void>(()=>{});
  readRef.current=(pressed=false)=>{
    const current=rowRef.current;
    if(!current||!online||inFlight.current||(!pressed&&document.hidden))return;
    if(!pressed&&noPreviewUntil.current?.ref===current.ref&&Date.now()<noPreviewUntil.current.at)return;
    const request=++sequence.current;inFlight.current=true;setBusy(true);
    const workspace=current.kind==='workroom'?{action:MOBILE_AGENT_SCREEN_ACTION,sessionId:current.ref}:{action:MOBILE_AGENT_SCREEN_ACTION,agentRef:current.ref};
    Promise.resolve().then(()=>transportRef.current({operation:'workspace',requestId:commonMemoryUuid(),targetId:current.projectId,workspace},pressed?{pressed:true}:undefined))
      .then(result=>{
        if(result.action!==MOBILE_AGENT_SCREEN_ACTION||!result.agentScreen)throw Error();
        if(sequence.current!==request)return;
        const shot=result.agentScreen;
        const transient=shot.status==='refused'&&shot.code==='busy'||shot.status==='unavailable'&&shot.reason==='unreadable';
        noPreviewUntil.current=shot.status==='unavailable'&&shot.reason==='no-preview'?{ref:current.ref,at:Date.now()+NO_PREVIEW_REFRESH_MS}:null;
        setShots(prev=>transient&&prev[current.ref]?.status==='text'?prev:{...prev,[current.ref]:shot});
        setError(transient?MOBILE_AGENT_SCREEN_TEXT[shot.status==='refused'?shot.code:shot.reason]:'');
        if(shot.status==='refused'&&shot.code!=='busy')callbacks.current.onStale();
      })
      .catch(cause=>{
        if(sequence.current!==request)return;
        if(callbacks.current.isOlderMac(cause)){callbacks.current.onUnsupported(current);return;}
        const message=cause instanceof Error?cause.message:'';
        if(message===MOBILE_AGENTS_PERMISSION){setShots({});noPreviewUntil.current=null;}
        setError(message===MOBILE_AGENTS_PERMISSION?message:'Mac의 응답이 지연되고 있습니다. 잠시 후 다시 확인합니다.');
      })
      .finally(()=>{if(sequence.current===request){inFlight.current=false;setBusy(false);}});
  };
  // Keyed on the agent's ref string and the connection — never on the rows array (a new array each list read).
  useEffect(()=>{
    sequence.current++;inFlight.current=false;setBusy(false);setError('');stick.current=true;
    if(!ref||!online)return;
    readRef.current();
    const onVisible=()=>{if(document.visibilityState==='visible')readRef.current();};
    document.addEventListener('visibilitychange',onVisible);
    const timer=setInterval(()=>readRef.current(),AGENT_SCREEN_REFRESH_MS);
    return()=>{sequence.current++;inFlight.current=false;clearInterval(timer);document.removeEventListener('visibilitychange',onVisible);};
  },[ref,kind,online]);
  // The page behind does not scroll while the view is open.
  useEffect(()=>{
    const root=document.documentElement;root.dataset.agentScreenView='open';
    const onKey=(event:KeyboardEvent)=>{if(event.key==='Escape')onCloseRef.current();};
    window.addEventListener('keydown',onKey);
    return()=>{delete root.dataset.agentScreenView;window.removeEventListener('keydown',onKey);};
  },[]);

  const shot=row?shots[row.ref]:undefined;
  const lines=shot?.status==='text'?shot.lines:null;
  // Pinned to the newest rows unless the person scrolled up to read.
  useLayoutEffect(()=>{const el=scroller.current;if(el&&stick.current)el.scrollTop=el.scrollHeight;},[lines,ref]);

  const swipe=useRef<{id:number;x:number;y:number}|null>(null);
  const move=(step:-1|1)=>{const next=index+step;if(next>=0&&next<rows.length)onIndex(next);};
  if(!row)return null;
  const where=row.kind==='workroom'?'워크룸':MOBILE_AGENT_SURFACE_LABEL[row.surface];
  const message=shot?.status==='unavailable'?MOBILE_AGENT_SCREEN_TEXT[shot.reason]:shot?.status==='refused'?MOBILE_AGENT_SCREEN_TEXT[shot.code]:'';
  const noPreview=shot?.status==='unavailable'&&shot.reason==='no-preview';
  const compact=!!noPreview||!lines&&(!online||!!error);
  const waiting=busy&&!shot&&!error&&online;
  const status=locked?`${SCREEN_LOCK_STALE_LIST}${shot?.status==='text'?` ${phoneDateTime(Date.parse(shot.capturedAt))}에 본 화면입니다.`:''}`
    :!online?`연결이 끊겼습니다.${shot?.status==='text'?` ${phoneDateTime(Date.parse(shot.capturedAt))}에 본 화면입니다.`:''}`
    :opening?.text??(error||(!noPreview&&shot&&shot.status!=='refused'?`${hostName||'Mac'} · ${phoneDateTime(Date.parse(shot.capturedAt))} 확인${shot.status==='text'&&shot.truncated?' · 최근 줄만':''}`:''));
  return createPortal(<div className="remote-agent-screen" role="dialog" aria-modal="true" aria-label={`${row.project} · ${MOBILE_AGENT_LABEL[row.agent]} 화면`} data-testid="remote-agent-screen" data-ref={row.ref} data-compact={compact||undefined}>
    <header className="remote-agent-screen__head">
      <button type="button" className="remote-agent-screen__icon" aria-label="에이전트 목록으로" data-testid="remote-agent-screen-back" onClick={onClose}><ChevronLeft aria-hidden="true"/></button>
      <div className="remote-agent-screen__title">
        <strong>{row.project} · {MOBILE_AGENT_LABEL[row.agent]}</strong>
        <small><span data-state={row.state}>{mobileAgentStatusLabel(row)}</span> · {where}{row.branch?` · ${row.branch}`:''}</small>
      </div>
      <button type="button" className="remote-agent-screen__icon" aria-label="화면 새로고침" data-testid="remote-agent-screen-refresh" disabled={!online||busy} onClick={()=>{stick.current=true;readRef.current(true);}}><RefreshCw aria-hidden="true"/></button>
    </header>
    <nav className="remote-agent-screen__switch" aria-label="에이전트 바꾸기">
      <button type="button" className="remote-agent-screen__icon" aria-label="이전 에이전트" data-testid="remote-agent-screen-prev" disabled={index<=0} onClick={()=>move(-1)}><ChevronLeft aria-hidden="true"/></button>
      <span className="remote-agent-screen__position" data-testid="remote-agent-screen-position" aria-live="polite">{index+1} / {rows.length}</span>
      <button type="button" className="remote-agent-screen__icon" aria-label="다음 에이전트" data-testid="remote-agent-screen-next" disabled={index>=rows.length-1} onClick={()=>move(1)}><ChevronRight aria-hidden="true"/></button>
    </nav>
    {row.title&&<p className="remote-agent-screen__thread">{row.title}</p>}
    <div className="remote-agent-screen__body" ref={scroller} data-testid="remote-agent-screen-body"
      onScroll={event=>{const el=event.currentTarget;stick.current=el.scrollTop+el.clientHeight>=el.scrollHeight-24;}}
      onPointerDown={event=>{if(event.isPrimary)swipe.current={id:event.pointerId,x:event.clientX,y:event.clientY};}}
      onPointerCancel={()=>{swipe.current=null;}}
      onPointerUp={event=>{const start=swipe.current;swipe.current=null;if(!start||start.id!==event.pointerId)return;
        const step=agentScreenSwipe(event.clientX-start.x,event.clientY-start.y);if(step)move(step);}}>
      {lines?(lines.length?<pre className="remote-agent-screen__text" data-testid="remote-agent-screen-text">{lines.join('\n')}</pre>
        :<p className="remote-agent-screen__empty">화면이 비어 있습니다.</p>)
        :message?<div className="remote-agent-screen__empty" data-testid="remote-agent-screen-message">{noPreview?<Monitor aria-hidden="true"/>:<TerminalSquare aria-hidden="true"/>}<p>{message}</p></div>
        :waiting&&<p className="remote-agent-screen__empty" role="status">Mac 화면을 확인하는 중입니다…</p>}
    </div>
    <footer className="remote-agent-screen__foot">
      <p className="remote-agent-screen__status" role="status" data-testid="remote-agent-screen-status">
        {status}
      </p>
      <button type="button" className="remote-agent-screen__primary" data-testid="remote-agent-screen-open" disabled={!online||!!opening?.sending} onClick={()=>onOpen(row)}>
        {row.kind==='workroom'?<><TerminalSquare aria-hidden="true"/>워크룸에서 이어 열기</>:<><Monitor aria-hidden="true"/>Mac 화면으로 보기</>}
      </button>
    </footer>
  </div>,document.body);
}
