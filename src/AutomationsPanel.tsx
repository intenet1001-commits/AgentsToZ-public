import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {X as XIcon} from 'lucide-react';
import {confirmAction} from './confirmAction';
import {restoreDialogFocus} from './dialogFocus';
import {
  DESKTOP_AUTOMATION_FILTER_LABEL,DESKTOP_AUTOMATION_KIND_LABEL,DESKTOP_AUTOMATION_STATE_LABEL,desktopAutomationActions,desktopAutomationCadence,
  desktopAutomationEnded,desktopAutomationRunLabel,desktopAutomationWhy,filterDesktopAutomations,
  type DesktopAutomation,type DesktopAutomationFilter,type DesktopAutomationList,type DesktopAutomationRun,type DesktopAutomationSource,
} from './desktopAutomations';
import {
  changeDesktopAutomation,checkWorkroomRunReceipt,defaultDesktopAutomationRequesters,dismissWorkroomRunReceipt,isAutomationConflict,
  readManualScheduleRun,runWorkroomScheduleNow,type DesktopAutomationRequesters,
} from './desktopAutomationsClient';
import type {PendingManualScheduleRun} from './workroomScheduleClient';

/**
 * 「자동화 · 이 Mac」 (docs/claude/mcp-ops.md 「자동화 한 목록」): every workroom schedule, 아젠투지봇 routine and the hall report
 * of this Mac, ended ones included, each with the reason it did not run. Loaded lazily; the App (package A) mounts it.
 *
 * - Pause is immediate (it only stops future runs). Resume, run-now, stop and delete ask first; resume and run-now start AI work.
 * - 「지금 실행」 saves its requestId before sending and, when the answer is unknown, only reads the receipt — never sends again.
 * - 「편집」 opens the bound session's 「예약 관리」 card (prompt, consent and session context live there) or the bot's routines.
 */
export interface AutomationsPanelProps {
  onClose():void;
  /** Opens the bound session's 「예약 관리」 card. Without it the row has no 편집 button. */
  onEditWorkroom?(target:{sessionId:string;targetId:string|null;scheduleId:string}):void;
  /** Opens that bot's routines (아젠투지봇 대화 창). */
  onEditBot?(botId:string):void;
  requesters?:DesktopAutomationRequesters;
  confirm?(message:string):Promise<boolean>;
}
const REFRESH_MS=30_000;
const SOURCE_LABEL:Record<DesktopAutomationSource,string>={workroom:'워크룸 예약',bot:'아젠투지봇 루틴'};
const button='min-h-9 rounded-md border border-zinc-700/60 px-2.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50';
const time=(at:number)=>new Date(at).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
/** 「제목」 예약 / 「제목」 루틴: both nouns take 을, so the sentences need no 을(를). */
const named=(a:DesktopAutomation)=>`「${a.title}」 ${a.kind==='bot'?'루틴':'예약'}`;

type Receipts=Record<string,PendingManualScheduleRun|null>;
/**
 * Escape closes this panel and claims the key. Opened from a session's 예약 관리 card, the panel sits inside that session's
 * modal <dialog>: an unclaimed Escape also fires the dialog's cancel — after the panel has unmounted (focus inside) or
 * from the page (focus fallen to body), so focus is no longer in [data-workroom-local-escape] and the session dialog
 * closed too: two layers for one key (integration review F6). Measured in Chromium and WebKit: a canceled keydown fires
 * no cancel.
 */
export function claimAutomationsEscape(event:{key:string;preventDefault():void},close:()=>void):boolean{
  if(event.key!=='Escape')return false;
  event.preventDefault();close();return true;
}

function readReceipts(rows:readonly DesktopAutomation[]):Receipts{
  const receipts:Receipts={};
  for(const a of rows)if(a.kind==='workroom'&&a.sessionId&&!(a.sessionId in receipts))receipts[a.sessionId]=readManualScheduleRun(a.sessionId);
  return receipts;
}

export function AutomationsPanel({onClose,onEditWorkroom,onEditBot,requesters=defaultDesktopAutomationRequesters,confirm=confirmAction}:AutomationsPanelProps){
  const [list,setList]=useState<DesktopAutomationList|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [filter,setFilter]=useState<DesktopAutomationFilter>('all'),[query,setQuery]=useState('');
  const [busy,setBusy]=useState(''),[receipts,setReceipts]=useState<Receipts>({}),[absent,setAbsent]=useState<Set<string>>(()=>new Set());
  const [expanded,setExpanded]=useState(''),[runs,setRuns]=useState<{id:string;rows:DesktopAutomationRun[]|null;error:string}|null>(null);
  const closeRef=useRef<HTMLButtonElement>(null),loading=useRef<Promise<void>|null>(null),alive=useRef(true);

  const load=useCallback((reason?:string)=>{
    if(loading.current)return loading.current;
    const pending=requesters.list().then(next=>{
      if(!alive.current)return;
      setList(next);setError('');setReceipts(readReceipts(next.automations));if(reason)setNotice(reason);
    }).catch(()=>{if(alive.current)setError('자동화 목록을 읽지 못했습니다');}).finally(()=>{loading.current=null;});
    loading.current=pending;
    return pending;
  },[requesters]);

  // A button that disables itself while its request runs drops focus to the page; Escape still closes from there.
  const closeLatest=useRef(onClose);closeLatest.current=onClose;
  useEffect(()=>{
    const onKey=(event:KeyboardEvent)=>{if(event.target===document.body||event.target===document.documentElement)claimAutomationsEscape(event,closeLatest.current);};
    document.addEventListener('keydown',onKey);
    return()=>document.removeEventListener('keydown',onKey);
  },[]);
  useEffect(()=>{
    alive.current=true;
    const opener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    closeRef.current?.focus({preventScroll:true});
    void load();
    return()=>{alive.current=false;restoreDialogFocus(opener);};
  },[load]);
  // Only while visible: 30 seconds, and once when the window comes back.
  useEffect(()=>{
    const tick=()=>{if(document.visibilityState==='visible')void load();};
    const timer=setInterval(tick,REFRESH_MS);
    document.addEventListener('visibilitychange',tick);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',tick);};
  },[load]);

  const loadRuns=useCallback(async(a:DesktopAutomation)=>{
    if(a.kind==='hall')return;
    setRuns({id:a.id,rows:null,error:''});
    try{const rows=await requesters.runs(a.kind,a.id);if(alive.current)setRuns({id:a.id,rows,error:''});}
    catch{if(alive.current)setRuns({id:a.id,rows:[],error:'실행 기록을 읽지 못했습니다'});}
  },[requesters]);

  /** One change, then the list again. A moved revision re-reads and says so; nothing is sent twice. */
  const act=async(a:DesktopAutomation,work:()=>Promise<string|null>)=>{
    if(busy)return;
    setBusy(a.kind+':'+a.id);setNotice('');
    try{
      const done=await work();
      if(done===null)return;// The person declined; nothing was sent.
      await load(done);
      if(expanded===a.id)void loadRuns(a);
    }catch(e){
      if(isAutomationConflict(e))await load('다른 곳에서 바뀌어 목록을 새로 읽었습니다');
      else{setNotice(e instanceof Error&&e.message?e.message:'자동화를 바꾸지 못했습니다');await load();}
    }finally{if(alive.current)setBusy('');}
  };

  const pause=(a:DesktopAutomation)=>act(a,async()=>{await changeDesktopAutomation(a,'pause',requesters);return `${named(a)}을 일시정지했습니다`;});
  const resume=(a:DesktopAutomation)=>act(a,async()=>{
    const message=a.kind==='bot'
      ?`${named(a)}을 다시 켤까요?\n다시 켜면 정한 때마다 봇에게 이 요청을 보냅니다. 지금 봇 설정이 적용됩니다.`
      :`${named(a)}을 다시 켤까요?\n다시 켜면 예약된 시각에 AI 작업이 시작됩니다. 예약 시각이 이미 지났으면 곧바로 시작됩니다. 승인 없이 실행하는 작업 세션이면 그대로 적용됩니다.`;
    if(!await confirm(message))return null;
    await changeDesktopAutomation(a,'resume',requesters);return `${named(a)}을 다시 켰습니다`;
  });
  const stop=(a:DesktopAutomation)=>act(a,async()=>{
    if(!await confirm(`${named(a)}을 끝낼까요?\n앞으로 실행하지 않습니다. 진행 중인 AI 작업은 취소하지 않고, 실행 기록은 남습니다.`))return null;
    await changeDesktopAutomation(a,'stop',requesters);return `${named(a)}을 끝냈습니다`;
  });
  const remove=(a:DesktopAutomation)=>act(a,async()=>{
    if(!await confirm(`${named(a)}을 삭제할까요?\n이후 실행은 멈추고, 이미 시작된 작업과 실행 기록은 남습니다.`))return null;
    await changeDesktopAutomation(a,'remove',requesters);return `${named(a)}을 삭제했습니다`;
  });
  const runNow=(a:DesktopAutomation)=>act(a,async()=>{
    const message=a.kind==='bot'
      ?`${named(a)}을 지금 봇에게 보낼까요?\n다음 정한 때는 그대로입니다.`
      :`${named(a)}을 지금 실행할까요?\n연결된 작업 세션에 예약한 작업을 바로 보냅니다. 결과를 모르면 다시 보내지 않고 확인만 합니다.`;
    if(!await confirm(message))return null;
    if(a.kind==='bot'){await requesters.bot({id:a.id,expectedRevision:a.revision,change:'run-now'});return `${named(a)}을 봇에게 보냈습니다`;}
    try{
      const outcome=await runWorkroomScheduleNow(a,requesters.schedule);
      return outcome.state==='recorded'?`${named(a)} 실행을 기록했습니다 · ${desktopAutomationRunLabel('workroom',outcome.run.state)}`
        :'실행했는지 확인 중입니다 · 다시 보내지 않습니다';
    }catch(e){
      if(isAutomationConflict(e))throw e;
      // The receipt stays: the row now offers only 「실행 결과 확인」.
      return '지금 실행 결과를 확인하지 못했습니다 · 다시 보내지 않았습니다. 「실행 결과 확인」을 누르세요';
    }
  });
  const checkReceipt=(a:DesktopAutomation,receipt:PendingManualScheduleRun)=>act(a,async()=>{
    const run=await checkWorkroomRunReceipt(a.sessionId!,receipt,requesters.schedule);
    if(run)return `원래 실행 기록 · ${desktopAutomationRunLabel('workroom',run.state)}`;
    setAbsent(prev=>new Set(prev).add(receipt.requestId));
    return '원래 요청의 실행 기록이 없습니다 · 실행되지 않았습니다';
  });
  const retryReceipt=(a:DesktopAutomation,receipt:PendingManualScheduleRun)=>act(a,async()=>{
    // Sent again, so "not recorded" no longer holds: until the next check the row says 확인 중 and offers no 확인 닫기, even when
    // this answer is lost (a dismissed receipt would let 「지금 실행」 send a new requestId while this one may be running).
    setAbsent(prev=>{const next=new Set(prev);next.delete(receipt.requestId);return next;});
    // The same requestId: the host answers its existing run instead of starting a second one.
    const result=await requesters.schedule(receipt);
    if(result.run?.scheduleId===receipt.id){await checkWorkroomRunReceipt(a.sessionId!,receipt,requesters.schedule);return `원래 실행 기록 · ${desktopAutomationRunLabel('workroom',result.run.state)}`;}
    return '실행했는지 확인 중입니다 · 다시 보내지 않습니다';
  });
  const dismissReceipt=(a:DesktopAutomation,receipt:PendingManualScheduleRun)=>{dismissWorkroomRunReceipt(a.sessionId!,receipt);setReceipts(prev=>({...prev,[a.sessionId!]:null}));};
  const review=(a:DesktopAutomation,run:DesktopAutomationRun)=>act(a,async()=>{
    if(!await confirm('이 실행의 실제 결과를 확인했나요?\n「확인함」으로 표시하면 이 실행은 다시 보내지 않습니다.'))return null;
    await requesters.schedule({operation:'review',runId:run.id,confirmed:true});return '실행 결과를 확인함으로 표시했습니다';
  });

  const rows=list?.automations??[];
  const shown=useMemo(()=>filterDesktopAutomations(rows,filter,query),[rows,filter,query]);
  const counts=useMemo(()=>({all:rows.length,on:rows.filter(a=>a.state==='active').length,held:rows.filter(a=>a.state==='paused'||a.state==='needs-human').length,
    ended:rows.filter(desktopAutomationEnded).length}),[rows]);

  const row=(a:DesktopAutomation)=>{
    const actions=desktopAutomationActions(a),key=a.kind+':'+a.id,working=busy===key,locked=!!busy;
    const receipt=a.kind==='workroom'&&a.sessionId?receipts[a.sessionId]??null:null;
    const ownReceipt=receipt?.id===a.id?receipt:null,otherReceipt=!!receipt&&!ownReceipt;
    const receiptAbsent=!!ownReceipt&&absent.has(ownReceipt.requestId);
    const canRetry=receiptAbsent&&a.state==='active'&&a.revision===ownReceipt!.expectedRevision;
    const why=list?desktopAutomationWhy(a,list):a.reason;
    const target=a.kind==='workroom'?`${a.targetLabel??'프로젝트'}${a.agent?` · ${a.agent}`:''} · ${a.sessionLive?'작업 세션 실행 중':'작업 세션 끝남'}${a.autoRestore?' · 자동 복원 허용':''}`
      :a.kind==='bot'?(a.botLabel??'아젠투지봇'):'선임 자리';
    const next=a.nextAt!==null?`다음 ${time(a.nextAt)}`:desktopAutomationEnded(a)?'더 실행하지 않습니다':'다음 실행 없음';
    return <li key={key} data-testid="automation-row" data-kind={a.kind} data-state={a.state} aria-busy={working||undefined}
      className="rounded-lg border border-zinc-700/60 bg-[var(--bg-elevated)] p-3 text-xs text-[var(--text-primary)]">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words text-sm font-semibold">{a.title}</p>
          <p className="mt-0.5 text-[var(--text-secondary)]">{DESKTOP_AUTOMATION_KIND_LABEL[a.kind]} · {target}</p>
        </div>
        <span data-testid="automation-state" data-level={a.state==='needs-human'?'warn':a.state==='active'?'ok':'muted'}
          className={`shrink-0 rounded-full border px-2 py-0.5 ${a.state==='needs-human'?'border-[var(--warn)] text-[var(--warn)]':a.state==='active'?'border-[var(--ok)] text-[var(--ok)]':'border-zinc-700/60 text-[var(--text-secondary)]'}`}>
          {DESKTOP_AUTOMATION_STATE_LABEL[a.state]}
        </span>
      </div>
      <p className="mt-1.5 text-[var(--text-secondary)]">{a.kind==='hall'&&a.everyMinutes===null?'지정 시각':desktopAutomationCadence(a.everyMinutes)} · {next}{a.maxRuns!==null?` · ${a.runs}/${a.maxRuns}회`:''}</p>
      <p className="mt-0.5 text-[var(--text-secondary)]">{a.lastRun?`마지막 ${time(a.lastRun.startedAt)} · ${desktopAutomationRunLabel(a.kind,a.lastRun.state)}`:a.kind==='hall'?'선임 Mac이 6시간마다 보냅니다':'아직 실행하지 않았습니다'}</p>
      {why&&<p data-testid="automation-why" className="mt-1.5 break-words">{why}</p>}
      {ownReceipt&&<div data-testid="automation-receipt" className="mt-2 space-y-1.5 rounded-md border border-[var(--warn)] p-2">
        <p role="status">{receiptAbsent?'원래 요청의 실행 기록이 없습니다 · 실행되지 않았습니다':'지금 실행을 보냈는지 확인 중입니다 · 다시 보내지 않습니다'}</p>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={button} disabled={locked} data-testid="automation-receipt-check" onClick={()=>void checkReceipt(a,ownReceipt)}>실행 결과 확인</button>
          {canRetry&&<button type="button" className={button} disabled={locked} data-testid="automation-receipt-retry" onClick={()=>void retryReceipt(a,ownReceipt)}>같은 실행 다시 요청</button>}
          {receiptAbsent&&!canRetry&&<button type="button" className={button} disabled={locked} data-testid="automation-receipt-dismiss" onClick={()=>dismissReceipt(a,ownReceipt)}>확인 닫기</button>}
        </div>
      </div>}
      {a.kind!=='hall'&&<div className="mt-2 flex flex-wrap gap-1.5">
        {actions.pause&&<button type="button" className={button} disabled={locked} data-testid="automation-pause" onClick={()=>void pause(a)}>일시 중지</button>}
        {(a.state==='paused'||a.state==='needs-human')&&<button type="button" className={button} disabled={locked||!actions.resume} data-testid="automation-resume"
          title={!actions.resume?actions.disabledReason:undefined} onClick={()=>void resume(a)}>다시 켜기</button>}
        {a.state==='active'&&<button type="button" className={button} disabled={locked||!actions.runNow||!!receipt} data-testid="automation-run-now"
          title={!actions.runNow?actions.disabledReason:otherReceipt?'같은 작업 세션의 지금 실행 결과를 먼저 확인하세요':undefined} onClick={()=>void runNow(a)}>지금 실행</button>}
        {a.kind==='workroom'&&onEditWorkroom&&!desktopAutomationEnded(a)&&<button type="button" className={button} disabled={locked||!actions.edit} data-testid="automation-edit"
          title={!actions.edit?actions.disabledReason:undefined} onClick={()=>onEditWorkroom({sessionId:a.sessionId!,targetId:a.targetId,scheduleId:a.id})}>편집</button>}
        {a.kind==='bot'&&onEditBot&&a.botId&&<button type="button" className={button} disabled={locked} data-testid="automation-edit" onClick={()=>onEditBot(a.botId!)}>편집</button>}
        {actions.stop&&<button type="button" className={button} disabled={locked} data-testid="automation-stop" onClick={()=>void stop(a)}>끝내기</button>}
        {actions.remove&&<button type="button" className={button} disabled={locked} data-testid="automation-remove" onClick={()=>void remove(a)}>삭제</button>}
        <button type="button" className={button} aria-expanded={expanded===a.id} data-testid="automation-runs-toggle"
          onClick={()=>{if(expanded===a.id){setExpanded('');return;}setExpanded(a.id);void loadRuns(a);}}>실행 기록</button>
      </div>}
      {!actions.edit&&actions.disabledReason&&a.kind==='workroom'&&!desktopAutomationEnded(a)&&<p data-testid="automation-disabled-reason" className="mt-1.5 text-[var(--text-secondary)]">{actions.disabledReason}</p>}
      {expanded===a.id&&<div className="mt-2" data-testid="automation-runs">
        {runs?.id!==a.id||runs.rows===null?<p role="status">실행 기록을 읽는 중…</p>
          :runs.error?<p role="alert">{runs.error}</p>
          :runs.rows.length===0?<p>실행 기록이 없습니다</p>
          :<ol className="space-y-1.5" aria-label={`${a.title} 실행 기록`}>{runs.rows.map(run=><li key={run.id} className="rounded-md border border-zinc-700/60 p-2">
            <p>{time(run.startedAt)} · {desktopAutomationRunLabel(a.kind,run.state)}</p>
            {run.reason&&<p className="mt-0.5 break-words text-[var(--text-secondary)]">{run.reason}</p>}
            {run.reviewable&&a.kind==='workroom'&&<button type="button" className={button+' mt-1.5'} disabled={locked} data-testid="automation-review" onClick={()=>void review(a,run)}>확인함</button>}
          </li>)}</ol>}
      </div>}
    </li>;
  };

  return <div data-testid="automations-panel-scrim" className="fixed inset-0 z-[9500] flex items-center justify-center bg-[var(--dialog-scrim)] p-4 backdrop-blur-sm"
    onMouseDown={event=>{if(event.target===event.currentTarget)onClose();}}>
    <div role="dialog" aria-modal="true" aria-labelledby="automations-panel-title" data-testid="automations-panel"
      onKeyDown={event=>{if(claimAutomationsEscape(event,onClose))event.stopPropagation();}}
      className="flex max-h-[calc(var(--ui-viewport-height,100dvh)-32px)] w-full max-w-2xl flex-col gap-3 overflow-hidden rounded-xl border border-zinc-700/60 bg-[var(--bg-card)] p-4 shadow-[var(--dialog-shadow)]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id="automations-panel-title" className="text-sm font-semibold text-[var(--text-primary)]">자동화 · 이 Mac</h3>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">이 Mac의 워크룸 예약, 아젠투지봇 루틴, 전체방 정기 업무보고입니다. 다른 기기의 자동화는 그 기기에서 봅니다.</p>
        </div>
        <button ref={closeRef} type="button" data-testid="automations-panel-close" onClick={onClose} aria-label="닫기"
          className="rounded p-1 text-zinc-500 hover:text-[var(--text-primary)]"><XIcon className="h-4 w-4"/></button>
      </div>
      {list?.problems.map(p=><p key={p.source} role="alert" data-testid="automation-problem" className="rounded-md border border-[var(--danger)] p-2 text-xs text-[var(--text-primary)]">
        {SOURCE_LABEL[p.source]} 자동 실행이 {time(p.since)}부터 멈춰 있습니다 · {p.message}</p>)}
      {list&&list.unread.length>0&&<p role="status" data-testid="automation-partial" className="text-xs text-[var(--warn)]">일부를 읽지 못했습니다({list.unread.map(s=>SOURCE_LABEL[s]).join(', ')})</p>}
      {list&&!list.hostEnabled&&rows.some(a=>a.kind==='workroom'&&a.state==='active')&&<p role="status" className="text-xs text-[var(--warn)]">이 실행에서는 워크룸 예약을 실행하지 않습니다 · 설치된 AgentsToZ에서 실행합니다</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        {(Object.keys(DESKTOP_AUTOMATION_FILTER_LABEL) as DesktopAutomationFilter[]).map(f=><button key={f} type="button" aria-pressed={filter===f} data-testid={`automation-filter-${f}`}
          onClick={()=>setFilter(f)} className={`${button} ${filter===f?'border-[var(--accent)] text-[var(--text-primary)]':''}`}>{DESKTOP_AUTOMATION_FILTER_LABEL[f]} {counts[f]}</button>)}
        <input type="search" value={query} onChange={event=>setQuery(event.target.value)} placeholder="이름·프로젝트·봇 찾기" aria-label="자동화 찾기" data-testid="automation-search"
          className="min-h-9 min-w-0 flex-1 basis-40 rounded-md border border-zinc-700/60 bg-[var(--bg-elevated)] px-2.5 text-base text-[var(--text-primary)] sm:text-xs"/>
      </div>
      {notice&&<p role="status" data-testid="automation-notice" className="text-xs text-[var(--text-primary)]">{notice}</p>}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {error&&!list?<div role="alert" className="space-y-2 text-xs text-[var(--text-primary)]"><p>{error}</p>
          <button type="button" className={button} data-testid="automation-retry" onClick={()=>void load()}>다시 시도</button></div>
        :error?<p role="alert" className="mb-2 text-xs text-[var(--warn)]">{error} · <button type="button" className="underline" onClick={()=>void load()}>다시 시도</button></p>:null}
        {!list&&!error&&<ul aria-busy="true" aria-label="자동화를 읽는 중" className="space-y-2">{[0,1,2].map(i=><li key={i} className="h-16 animate-pulse rounded-lg border border-zinc-700/60 bg-[var(--bg-elevated)]"/>)}</ul>}
        {list&&rows.length===0&&<p data-testid="automation-empty" className="text-xs text-[var(--text-secondary)]">예약이 없습니다. 워크룸 세션 메뉴 › 「예약 관리」에서 만들 수 있습니다</p>}
        {list&&rows.length>0&&shown.length===0&&<p className="text-xs text-[var(--text-secondary)]">이 조건에 맞는 자동화가 없습니다</p>}
        {list&&shown.length>0&&<ul className="space-y-2" data-testid="automation-list">{shown.map(row)}</ul>}
      </div>
    </div>
  </div>;
}
export default AutomationsPanel;
