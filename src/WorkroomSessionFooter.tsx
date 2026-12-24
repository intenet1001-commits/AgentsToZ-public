import {commonMemoryUuid as requestUuid} from './commonMemoryCrypto';
import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ErrorVocActions} from './RemoteVocComposer';
import type {AiTerminalSummary} from './aiTerminalProtocol';
import {normalizeMobileWorkspaceResult,type MobileWorkspaceRequest,type MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {workroomMemoryAlertShown,workroomMemorySettingsHint,workroomSaveBlockedHint,type WorkroomSessionStatus} from './workroomSessionStatus';
import type {WorkroomCliInfo} from './workroomCliCommands';
import {pickWeeklyLimit,weeklyLimitResetLabel,type WorkroomWeeklyLimit} from './workroomWeeklyLimit';
import {isTauri} from './lib/env';
import {phoneDateTime} from './phoneTime';
import './WorkroomSessionFooter.css';
/** Save states the host reports when it could not confirm a save: the chip asks the person to check (ux-b fix, 2026-12-01). */
export const WORKROOM_SAVE_CHECK_STATES:readonly string[]=['recovery-required','unconfirmed','failed'];
const MEMORY_READ_LABELS = {project:'프로젝트 DEV',use:'제품 USE','shared-ops':'공유 OPS','device-ops':'기기 운영',
 'user-profile':'내 프로필','ceo-profile':'CEO 기준',common:'공통기억'};
const SAVE_UNKNOWN_SUFFIX='결과를 확인하기 전에는 다시 보내지 않습니다.';
export type WorkroomTransport=(request:MobileWorkspaceRequest)=>Promise<MobileWorkspaceResult>;

/**
 * A message for the person (2026-12-01, ux-b): no service or pipeline names, and a raw transport error («Fixture workspace
 * unsupported», «Failed to fetch») becomes Korean copy with the original kept for 「자세히」. Pure.
 */
export function plainWorkroomMemoryMessage(raw:string):{text:string;detail?:string}{
  const scrubbed=raw.replace(/supabase(\s*백업)?/gi,'원격 백업').trim();
  if(/[가-힣]/.test(raw))return {text:scrubbed};
  const text=/unsupported|not supported|unknown action|404|older/i.test(raw)?'이 화면에서는 기억 상태를 확인할 수 없습니다.'
    :/timeout|timed out/i.test(raw)?'응답이 늦어 기억 상태를 확인하지 못했습니다. 잠시 뒤 다시 확인해 주세요.'
    :/network|fetch|offline|econn|socket/i.test(raw)?'연결이 끊겨 기억 상태를 확인하지 못했습니다.'
    :'기억 상태를 확인하지 못했습니다. 잠시 뒤 다시 확인해 주세요.';
  return scrubbed?{text,detail:scrubbed}:{text};
}

/** 「3분 전」 for the memory chip; a date past a day. Pure. */
export function workroomSavedAgo(at:string,now=Date.now()):string{
  const time=Date.parse(at);if(!Number.isFinite(time))return '';
  const minutes=Math.floor(Math.max(0,now-time)/60_000);
  if(minutes<1)return '방금';
  if(minutes<60)return `${minutes}분 전`;
  if(minutes<24*60)return `${Math.floor(minutes/60)}시간 전`;
  return phoneDateTime(at,now);
}

function PlainMessage({raw,suffix='',role='status',voc=false}:{raw:string;suffix?:string;role?:'status'|'alert';voc?:boolean}){
  // The raw text is mapped first; a Korean suffix of ours is added after, so it never hides an English transport error.
  const {text:mapped,detail}=plainWorkroomMemoryMessage(raw);const text=suffix?mapped+' '+suffix:mapped;
  return <p role={role}>{text}{detail&&<details className="workroom-memory-detail"><summary>자세히</summary><code>{detail}</code></details>}{voc&&<ErrorVocActions message={text} surface="workroom-session"/>}</p>;
}

export function WorkroomSessionFooter({session,visible,transport,contextUsed,scope,onClose,onPause,onReturnFocus,cliInfo={},modelCommands=[],onCommand,usageReadable=false,effortBadge,effortAdvice,onMemorySettings,phone=false,onContext,contextAction,memoryDestination}:{usageReadable?:boolean;memoryDestination?:string;
 /** The context reading this footer shows, as it changes (the panel's 「압축」 judges its outcome by it, src/workroomCompactAction.ts). */
 onContext?:(reading:{sessionId:string;percent:number|null;key:string|null})=>void;
 /** Beside the context chip (「압축」). The phone's full-screen view shows its own strip by the composer instead. */
 contextAction?:React.ReactNode;
 /** A phone's remote Workroom: it has no 「메인 창」 to point at. */
 phone?:boolean;
 /** 「에포트 자동」 (w16): the receipt beside the model/effort the CLI shows, and a line of advice under the metrics. */
 effortBadge?:React.ReactNode;effortAdvice?:React.ReactNode;
 /** The memory chip's 「설정」: this project's memory settings. Absent where they cannot open (a phone, a pop-out). */
 onMemorySettings?:()=>void;
 session:AiTerminalSummary;visible:boolean;transport:WorkroomTransport;contextUsed:number|null;scope:string;cliInfo?:WorkroomCliInfo;modelCommands?:readonly {command:string;label:string}[];onCommand?:(command:string)=>void;onReturnFocus?:()=>void;onClose:(policy:'skip'|'saved',requestId?:string)=>Promise<void>;onPause:(paused:boolean)=>void}) {
 const key='agentstoz-workroom-save:'+scope+':'+session.id;
 const [receipt,setReceipt]=useState<string>(()=>{try{return sessionStorage.getItem(key)??''}catch{return ''}});
 const [status,setStatus]=useState<WorkroomSessionStatus|null>(null),[error,setError]=useState(''),[dialog,setDialog]=useState(false),[busy,setBusy]=useState(false);
 const [closeError,setCloseError]=useState(''),[contextOpen,setContextOpen]=useState(false),[checkNotice,setCheckNotice]=useState('');
 // A save whose transport threw: its outcome is unknown, so it is never sent again (the suffix says so under the mapped error).
 const [errorSuffix,setErrorSuffix]=useState(''),[unknownSend,setUnknownSend]=useState('');
 const [memoryOpen,setMemoryOpen]=useState(false),[now,setNow]=useState(()=>Date.now());
 const modal=useRef<HTMLDialogElement>(null),primary=useRef<HTMLButtonElement>(null),chip=useRef<HTMLButtonElement>(null),popover=useRef<HTMLDivElement>(null);
 // Codex's weekly allowance from the Mac's own account endpoint (server-cached). Claude's
 // `/usage` launches a CLI per read, so it is not polled here. A phone cannot reach this API.
 const [weekly,setWeekly]=useState<WorkroomWeeklyLimit|null>(null);
 useEffect(()=>{
  if(!visible||!usageReadable||session.agent!=='codex')return;let stopped=false;
  const read=()=>fetch(`${isTauri()?'http://127.0.0.1:3001':''}/api/ai-usage/codex`).then(r=>r.ok?r.json():null).then(j=>{if(!stopped)setWeekly(pickWeeklyLimit(j?.rateLimits))}).catch(()=>{});
  void read();const timer=setInterval(()=>{if(!document.hidden)void read()},5*60_000);
  return()=>{stopped=true;clearInterval(timer)};
 },[visible,usageReadable,session.agent]);
 // The close dialog opens on 「저장하고 종료」: showModal would otherwise focus its first button.
 useEffect(()=>{if(dialog&&!modal.current?.open){modal.current?.showModal();primary.current?.focus();}},[dialog]);
 useEffect(()=>{if(!visible)return;const timer=setInterval(()=>setNow(Date.now()),30_000);return()=>clearInterval(timer)},[visible]);
 // The memory popover: placed above the chip (the footer sits at the bottom), closed by Escape or a press outside.
 useLayoutEffect(()=>{
  if(!memoryOpen)return;
  const viewport=window.visualViewport;
  const place=()=>{
   const anchor=chip.current?.getBoundingClientRect(),panel=popover.current;
   if(!anchor||!panel||!panel.offsetWidth)return;
   // Browser zoom scales the fixed popover with the app root. Anchor and viewport bounds are already in screen CSS pixels.
   const scale=panel.getBoundingClientRect().width/panel.offsetWidth;
   if(!scale)return;
   const inset=12,gap=6;
   const left=(viewport?.offsetLeft??0)+inset,top=(viewport?.offsetTop??0)+inset;
   const width=Math.max(1,(viewport?.width??window.innerWidth)-2*inset);
   const height=Math.max(1,(viewport?.height??window.innerHeight)-2*inset);
   panel.style.width=`${Math.min(320,width/scale)}px`;
   panel.style.maxHeight=`${height/scale}px`;
   const bounds=panel.getBoundingClientRect();
   const desiredLeft=Math.max(left,Math.min(anchor.left,left+width-bounds.width));
   const above=anchor.top-bounds.height-gap;
   const desiredTop=Math.max(top,Math.min(above>=top?above:anchor.bottom+gap,top+height-bounds.height));
   panel.style.left=`${(Number.parseFloat(panel.style.left)||0)+(desiredLeft-bounds.left)/scale}px`;
   panel.style.top=`${(Number.parseFloat(panel.style.top)||0)+(desiredTop-bounds.top)/scale}px`;
  };
  const outside=(e:PointerEvent)=>{const target=e.target as Node;if(!popover.current?.contains(target)&&!chip.current?.contains(target))setMemoryOpen(false);};
  const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();e.stopPropagation();setMemoryOpen(false);chip.current?.focus();}};
  let raf=0;
  const schedule=()=>{if(!raf)raf=requestAnimationFrame(()=>{raf=0;place();});};
  place();schedule();
  document.addEventListener('pointerdown',outside,true);document.addEventListener('keydown',escape,true);
  window.addEventListener('resize',schedule);window.addEventListener('scroll',schedule,true);
  viewport?.addEventListener('resize',schedule);viewport?.addEventListener('scroll',schedule);
  return()=>{
   cancelAnimationFrame(raf);
   document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',escape,true);
   window.removeEventListener('resize',schedule);window.removeEventListener('scroll',schedule,true);
   viewport?.removeEventListener('resize',schedule);viewport?.removeEventListener('scroll',schedule);
  };
 },[memoryOpen,status,error,checkNotice]);
 const alive=useRef(true),flight=useRef(false),intent=useRef(false),closing=useRef(false),saveFlight=useRef(false);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;intent.current=false;onPause(false)}},[onPause]);
 const accept=(r:MobileWorkspaceResult)=>{
  const result=normalizeMobileWorkspaceResult(r).workroom;
  if(!result||result.sessionId!==session.id)throw new Error('현재 세션의 기억 상태를 확인하지 못했습니다.');
  if(alive.current){setStatus(result);setError('');setErrorSuffix('');}return result;
 };
 const finish=async(s:WorkroomSessionStatus,id:string)=>{
  if(!alive.current||!intent.current||closing.current)return;
  if(s.save.requestId!==id||!s.save.localSaved)return;
  closing.current=true;intent.current=false;
  try{await onClose('saved',id)}catch(e){if(alive.current)setCloseError(e instanceof Error?e.message:String(e))}
  finally{closing.current=false;if(alive.current){setBusy(false);onPause(false)}}
 };
 const refresh=async()=>{
  if(flight.current||saveFlight.current)return;flight.current=true;
  try{
   const r=await transport({operation:'workspace',requestId:requestUuid(),targetId:session.targetId,workspace:{action:'workroom.status',sessionId:session.id,...(receipt?{saveRequestId:receipt}:{})}});
   const s=accept(r);if(receipt)await finish(s,receipt);
   if(s.save.state!=='saving'&&!s.save.localSaved&&intent.current){intent.current=false;setBusy(false);onPause(false);}
  }catch(e){if(alive.current){setError(e instanceof Error?e.message:String(e));setErrorSuffix('');}}finally{flight.current=false;if(alive.current)setCheckNotice('')}
 };
 // `refresh` returns early while a request is in flight, so the button looked dead exactly when
 // someone presses it — during a save. Say what it is waiting for instead of doing nothing.
 const checkStatus=()=>{
  if(flight.current||saveFlight.current){setCheckNotice('기억하기 요청이 진행 중입니다. 결과가 오면 이 자리에 표시됩니다.');return;}
  setCheckNotice('');void refresh();
 };
 useEffect(()=>{if(!visible)return;void refresh();const timer=setInterval(()=>void refresh(),receipt&&(!status||status.save.requestId!==receipt||status.save.state==='saving'||status.save.state==='unconfirmed')?3000:15000);return()=>clearInterval(timer)},[visible,receipt,transport,status?.save.state]);
 const save=async(exit:boolean)=>{
  if(saveFlight.current||busy)return;
  // Never issue another attempt while an earlier request is uncertain.
  const retryUnadmitted=!!receipt&&status?.save.state==='not-admitted'&&status.save.requestId===null;
  if(receipt&&!retryUnadmitted&&(!status||status.save.requestId!==receipt||status.save.state==='saving'||status.save.state==='unconfirmed'||status.save.state==='recovery-required')){setError('이전 기억하기 결과를 먼저 확인하세요.');setErrorSuffix('');return;}
  // A missing host admission is safe to retry only with the original ID. If the
  // first request arrives late, the durable job ledger deduplicates both calls.
  const id=retryUnadmitted?receipt:requestUuid();saveFlight.current=true;setBusy(true);intent.current=exit;if(exit)onPause(true);setError('');setCloseError('');setUnknownSend('');
  try{sessionStorage.setItem(key,id)}catch{/* The live component still fences retries. */}
  setReceipt(id);
  try{
   const s=accept(await transport({operation:'workspace',requestId:id,targetId:session.targetId,workspace:{action:'workroom.save',sessionId:session.id}}));
   await finish(s,id);
   if(s.save.state!=='saving'&&!s.save.localSaved){intent.current=false;onPause(false);}
  }catch(e){if(alive.current){setError(e instanceof Error?e.message:String(e));setErrorSuffix(SAVE_UNKNOWN_SUFFIX);setUnknownSend(id);}}
  finally{saveFlight.current=false;if(alive.current)setBusy(false)}
 };
 const cancel=()=>{intent.current=false;setDialog(false);onPause(false)};
 const unavailable=!!error||!status?.initialized;
 const waiting=busy||!!receipt&&(!status||status.save.requestId!==receipt&&status.save.state!=='not-admitted'||['saving','unconfirmed','recovery-required'].includes(status.save.state));
 // The host could not confirm the last save (recovery-required, unconfirmed, failed): never 「저장 중…」 and never a green 「저장됨」.
 const needsCheck=!!status&&!!status.save.requestId&&status.save.requestId===receipt&&WORKROOM_SAVE_CHECK_STATES.includes(status.save.state);
 // Truly in flight: this tab's request, or the host still saving it. A save whose transport threw is not in flight.
 // A save whose transport threw stays unknown until the host names that request (or says it was never admitted).
 const sendUnknown=!busy&&!!unknownSend&&unknownSend===receipt&&!(status&&(status.save.requestId===receipt||status.save.state==='not-admitted'));
 const inFlight=busy||!error&&!needsCheck&&!sendUnknown&&waiting;
 // Why 「지금 기억하기」 is off, said in words beside it (not only in a tooltip).
 const saveBlocked=workroomSaveBlockedHint({needsCheck,saveState:status?.save.state,sendUnknown,waiting,error:!!error,busy,initialized:status?.initialized,unavailable});
 // The popover is closed (display:none) most of the time: an error or a save to check is said in the footer line too.
 const memoryAlert=workroomMemoryAlertShown({popoverOpen:memoryOpen,dialogOpen:dialog,error:!!error,needsCheck,sendUnknown});
 const percent=session.agent==='codex'?contextUsed:status?.context.usedPercent??null;
 const rounded=percent===null?null:Math.round(percent*10)/10;
 // What makes a reading new: Claude's statusline capture time; Codex's footer value (it is read from the screen as it changes).
 const contextKey=percent===null?null:session.agent==='codex'?`codex:${percent}`:status?.context.observedAt??null;
 const onContextRef=useRef(onContext);onContextRef.current=onContext;
 useEffect(()=>{onContextRef.current?.({sessionId:session.id,percent,key:contextKey});},[session.id,percent,contextKey]);
 const level=percent===null?'unknown':percent>=90?'danger':percent>=70?'warn':'ok';
 const contextDetail=percent!==null
  ?`사용 ${rounded}% · 남음 ${Math.round((100-percent)*10)/10}% · ${session.agent==='codex'?'Codex CLI 하단 Context 표시를 읽은 값':`Claude statusline 측정${status?.context.observedAt?' · '+phoneDateTime(status.context.observedAt):''}`}${level==='danger'?' · 곧 가득 찹니다. 지금 기억하기 후 새 세션을 권합니다.':level==='warn'?' · 여유가 줄고 있습니다.':''}`
  :'';
 // One memory chip: what is known, nothing more. An unknown state says only 「기억」.
 const chipState=inFlight?'saving':needsCheck||sendUnknown||waiting&&error?'check':status?.lastSavedAt?'saved':status&&!status.initialized?'unprepared':status?'unsaved':error?'error':'unknown';
 const chipText=chipState==='saving'?'기억: 저장 중…':chipState==='check'?'기억: 확인 필요':chipState==='saved'?<>기억: 저장됨<span className="workroom-memory-chip-ago"> · {workroomSavedAgo(status!.lastSavedAt!,now)}</span></>
  :chipState==='unsaved'?'기억: 저장 안 됨':chipState==='unprepared'?'기억: 준비 필요':chipState==='error'?'기억: 확인 필요':'기억';
 const closeButton=<button type="button" className="ai-terminal-btn workroom-footer-close" data-testid="workroom-session-close" disabled={session.state!=='running'||busy} title={session.state!=='running'?'이미 끝난 세션입니다':undefined} onClick={()=>{setMemoryOpen(false);setDialog(true);}}>세션 종료</button>;
 return <footer className="workroom-session-footer workroom-session-footer--line" data-testid="workroom-session-footer">
  <div className="workroom-footer-line">
   <div className="workroom-footer-badges">
    {percent!==null&&<button type="button" className="workroom-context-usage" data-testid="workroom-context-usage" data-level={level} aria-expanded={contextOpen} onClick={()=>{setContextOpen(open=>!open);onReturnFocus?.()}}><span><span className="workroom-context-word">컨텍스트 </span>{rounded}%</span><span className="workroom-context-meter" aria-hidden="true"><span style={{width:`${Math.min(100,percent)}%`}}/></span></button>}
    {contextAction}
    {weekly&&<span className="workroom-weekly-limit" data-testid="workroom-weekly-limit" data-level={weekly.usedPercent>=90?'danger':weekly.usedPercent>=70?'warn':'ok'} title={`Codex 구독 주간 한도 · 사용 ${weekly.usedPercent}%${weeklyLimitResetLabel(weekly.resetsAt)?' · '+weeklyLimitResetLabel(weekly.resetsAt):''}`}>주간 <strong>{weekly.remainingPercent}% 남음</strong></span>}
    {(cliInfo.model||cliInfo.effort)&&<span className="workroom-cli-info" data-testid="workroom-cli-info" title="터미널 화면에 표시된 모델과 에포트입니다.">{cliInfo.model&&<strong>{cliInfo.model}</strong>}{cliInfo.model&&cliInfo.effort&&' · '}{cliInfo.effort&&<strong>{cliInfo.effort}</strong>}</span>}
    {!phone && effortBadge}
    {session.state==='running'&&onCommand&&modelCommands.map(c=><button type="button" key={c.command} className="ai-terminal-btn workroom-model-command" data-testid={`workroom-model-command-${c.command.slice(1)}`} title={`${c.command} 선택 화면을 엽니다. ←/→·↑/↓·번호로 고른 뒤 Enter(기본값으로 저장) 또는 s(이 세션만), 취소는 Esc. AI가 작업 중이면 그 작업이 끝난 뒤 열립니다.`} onClick={()=>onCommand(c.command)}>{c.label}</button>)}
   </div>
   <button ref={chip} type="button" className="workroom-memory-chip" data-testid="workroom-memory-chip" data-state={chipState} aria-haspopup="dialog" aria-expanded={memoryOpen} title={chipState==='check'&&status?.save.message?plainWorkroomMemoryMessage(status.save.message).text:status?.lastSavedAt?`마지막 기억 ${phoneDateTime(status.lastSavedAt)}`:undefined} onClick={()=>setMemoryOpen(open=>!open)}>{chipText}<span aria-hidden="true"> ▾</span></button>
   {closeButton}
  </div>
  {phone ? <div className="workroom-phone-effort">{effortBadge}{effortAdvice}</div> : effortAdvice}
  {contextOpen&&contextDetail&&<p className="workroom-context-details" data-testid="workroom-context-details">{contextDetail}</p>}
  {memoryAlert&&<div className="workroom-memory-alert" data-testid="workroom-memory-alert">{error?<PlainMessage raw={error} suffix={errorSuffix} role="alert"/>
   :<p role="alert">{status?.save.message?plainWorkroomMemoryMessage(status.save.message).text:saveBlocked}</p>}</div>}
  {/* Kept in the page while closed; what must be read while it is closed is the alert line above. */}
  <div ref={popover} className="workroom-memory-popover" data-testid="workroom-memory-popover" role="dialog" aria-label="세션 기억" hidden={!memoryOpen}>
   <strong className="workroom-memory-title">세션 기억</strong>
   {memoryDestination&&<p className="workroom-memory-line" data-testid="workroom-memory-destination">저장 위치 · {memoryDestination}</p>}
   <p className="workroom-memory-line">완료한 작업과 확인한 결정의 요약을 저장합니다.</p>
   {status?.save.localSaved&&<p className="workroom-memory-line" data-testid="workroom-memory-local-backup">이 기기에 저장됨 · {status.save.backupSaved?'백업 완료':'백업 완료 미확인'}</p>}
    {status?.projectMemorySources&&<details className="workroom-memory-line" data-testid="workroom-memory-sources">
     <summary>마지막 요청에 전달한 프로젝트 기억 · {status.projectMemorySources.length}개</summary>
     <ul>{status.projectMemorySources.map((title,index)=><li key={index}>{title}</li>)}</ul>
   </details>}
   {!!status?.memoryReads?.length&&<details className="workroom-memory-line" data-testid="workroom-memory-reads">
     <summary>이 워크룸이 조회한 기억</summary>
     <dl>{status.memoryReads.map(source=><div key={source.kind}><dt>{MEMORY_READ_LABELS[source.kind]}</dt>
       {source.titles.map(title=><dd key={title}>{title}</dd>)}</div>)}</dl>
   </details>}
   {status?.lastSavedAt&&<p className="workroom-memory-line">마지막 기억 {phoneDateTime(status.lastSavedAt)}</p>}
   {status?.save.message&&<PlainMessage raw={status.save.message}/>}
   {checkNotice&&<p role="status" data-testid="workroom-save-check-notice">{checkNotice}</p>}
   {error&&!dialog&&<PlainMessage raw={error} suffix={errorSuffix} role="alert" voc/>}
   <div className="workroom-memory-actions">
    <button type="button" className="ai-terminal-btn workroom-memory-primary" data-testid="workroom-save-now" disabled={unavailable||waiting} onClick={()=>{void save(false);onReturnFocus?.()}}>{status?.save.state==='not-admitted'?'같은 요청으로 다시 기억하기':'지금 기억하기'}</button>
    <button type="button" className="ai-terminal-btn" data-testid="workroom-save-check" onClick={()=>{checkStatus();onReturnFocus?.()}}>상태 확인</button>
    <button type="button" className="ai-terminal-btn" data-testid="workroom-memory-settings" disabled={!onMemorySettings} onClick={()=>{setMemoryOpen(false);onMemorySettings?.();}}>설정</button>
   </div>
   {saveBlocked&&<p className="workroom-memory-hint" data-testid="workroom-save-blocked">{saveBlocked}</p>}
   {!onMemorySettings&&<p className="workroom-memory-hint" data-testid="workroom-memory-settings-hint">{workroomMemorySettingsHint(phone)}</p>}
  </div>
  {dialog&&<dialog ref={modal} aria-label="세션 종료 전 저장" className="workroom-exit-dialog workroom-exit-dialog--plain" onCancel={cancel}>
   <h3 className="workroom-exit-title">세션을 종료할까요?</h3>
   {memoryDestination&&<p className="workroom-memory-line">저장 위치 · {memoryDestination}</p>}
   <p className="workroom-exit-body">「저장하고 종료」는 이 세션을 기억한 것을 확인한 뒤 AI를 끝냅니다.</p>
   {status?.save.message&&<PlainMessage raw={status.save.message}/>}
   {(error||closeError)&&<PlainMessage raw={closeError||error} suffix={closeError?'':errorSuffix} role="alert" voc/>}
   {inFlight&&<p className="workroom-memory-hint">요청한 기억하기는 취소하거나 화면을 옮겨도 계속됩니다.</p>}
   {(unavailable||needsCheck)&&!inFlight&&<p className="workroom-memory-hint">{saveBlocked||'기억 상태를 확인한 뒤 저장하고 종료할 수 있습니다.'}</p>}
   <div className="workroom-exit-actions">
    <button type="button" className="ai-terminal-btn workroom-exit-cancel" onClick={cancel}>취소</button>
    <button type="button" className="ai-terminal-btn ai-terminal-btn--danger workroom-exit-skip" disabled={busy||closing.current} onClick={async()=>{if(closing.current)return;closing.current=true;intent.current=false;setBusy(true);try{await onClose('skip')}catch(e){if(alive.current)setError(e instanceof Error?e.message:String(e))}finally{closing.current=false;if(alive.current)setBusy(false)}}}>저장 없이 종료</button>
    <button ref={primary} type="button" className="ai-terminal-btn workroom-exit-primary" disabled={unavailable||waiting} onClick={()=>void save(true)}>저장하고 종료</button>
   </div>
  </dialog>}
 </footer>;
}
