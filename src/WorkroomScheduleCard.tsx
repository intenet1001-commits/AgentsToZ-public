import {useCallback,useEffect,useRef,useState} from 'react';
import {clearManualScheduleRun,manualScheduleRunKey,readManualScheduleRun,requestWorkroomSchedule,saveManualScheduleRun,type PendingManualScheduleRun,type WorkroomScheduleRequester,type WorkroomScheduleResult} from './workroomScheduleClient';
import {scheduleLocalDateInput,scheduleTimeFromInput,type WorkroomSchedule,type WorkroomScheduleRequest,type WorkroomScheduleState,type WorkroomScheduleRun,type WorkroomScheduleRunState} from './workroomScheduleProtocol';
const stateNames:Record<WorkroomScheduleState,string>={active:'예약 켜짐',paused:'일시정지',stopped:'종료',expired:'기한 만료',finished:'횟수 완료', 'needs-human':'확인 필요'};
const runNames:Record<WorkroomScheduleRunState,string>={dispatching:'전송 준비',submitted:'AI 결과 대기',completed:'응답 완료',unknown:'결과 확인 필요',failed:'실행 종료',reviewed:'사용자 확인 완료'};
const date=(t:number)=>new Date(t).toLocaleString();
const editable=(schedule:WorkroomSchedule)=>!['stopped','expired','finished'].includes(schedule.state);
// A disabled button looks disabled (Q7, 2026-12-12: [예약 만들기] looked pressable and said nothing); the reason sits beside it.
const button='min-h-11 rounded-lg border border-[var(--line)] px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50';
const field='mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-base';
/** `onShowAll` opens 「자동화 · 이 Mac」 (src/AutomationsPanel.tsx): every schedule, including ones whose session has ended. */
/**
 * Why 「예약 만들기」 (and each schedule's 「수정」, same condition) cannot be pressed — one line, or '' when it can or the card is
 * busy for a moment. The host's own problem text and errors stay in their own lines; this names the condition.
 */
export function scheduleCreateBlockedReason(state:Pick<WorkroomScheduleResult,'enabled'|'snapshot'|'problem'>|null,failed:boolean):string{
  if(!state)return failed?'예약 상태를 확인하지 못해 지금은 만들 수 없습니다. 「새로 고침」으로 다시 확인하세요.':'예약 상태를 확인하는 중입니다.';
  if(!state.enabled)return '예약은 설치된 AgentsToZ 실행 호스트에서만 만들 수 있습니다.';
  if(!state.snapshot)return state.problem?'이 세션의 상태를 확인하지 못해 예약을 만들 수 없습니다.':'이 세션에서는 예약을 만들 수 없습니다.';
  return '';
}
/** Why 「예약 켜기」/「수정 저장」 cannot be pressed yet, or ''. A changed schedule already has its own message above the form. */
export function scheduleSubmitBlockedReason(model:string|null|undefined,consent:boolean):string{
  if(!model)return '이 세션의 모델을 확인하지 못해 예약을 켤 수 없습니다.';
  if(!consent)return '위 허용에 체크하면 켤 수 있습니다.';
  return '';
}
export function WorkroomScheduleCard({sessionId,visible,onOpen,onShowAll,onClose,request=requestWorkroomSchedule}:{sessionId:string;visible:boolean;onOpen:(id:string)=>void;onShowAll?:()=>void;/** Folds the card away (the 「⋯」 menu's 「예약 관리 닫기」 does the same). */onClose?:()=>void;request?:WorkroomScheduleRequester}){
  const [state,setState]=useState<WorkroomScheduleResult|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[open,setOpen]=useState(false);
  const [title,setTitle]=useState(''),[prompt,setPrompt]=useState(''),[mode,setMode]=useState<'continue'|'new-conversation'>('continue');
  const [next,setNext]=useState(()=>scheduleLocalDateInput(Date.now()+3600_000)),[end,setEnd]=useState(()=>scheduleLocalDateInput(Date.now()+86400_000));
  const [minutes,setMinutes]=useState('0'),[limit,setLimit]=useState('1'),[consent,setConsent]=useState(false),[autoRestore,setAutoRestore]=useState(false),[review,setReview]=useState('');
  const [editing,setEditing]=useState<WorkroomSchedule|null>(null),[removing,setRemoving]=useState<WorkroomSchedule|null>(null);
  const [manualRun,setManualRun]=useState<PendingManualScheduleRun|null>(()=>readManualScheduleRun(sessionId));
  const [absentManualId,setAbsentManualId]=useState(''),[manualNotice,setManualNotice]=useState('');
  const epoch=useRef(0),pending=useRef(false),createId=useRef(crypto.randomUUID());
  const listRequest=useRef<Promise<void>|null>(null);
  const [waitingForList,setWaitingForList]=useState(false);
  const refresh=useCallback((keepError=false)=>{
    if(pending.current||listRequest.current||!visible||document.visibilityState==='hidden')return;
    const generation=epoch.current;
    listRequest.current=request({operation:'list',sessionId}).then(value=>{
      if(generation===epoch.current){setState(value);if(!keepError)setError('');}
    }).catch(e=>{
      if(generation===epoch.current)setError(e instanceof Error?e.message:'예약을 확인하지 못했습니다.');
    }).finally(()=>{
      if(generation===epoch.current)listRequest.current=null;
    });
  },[sessionId,visible,request]);
  useEffect(()=>{epoch.current++;pending.current=false;listRequest.current=null;setWaitingForList(false);setState(null);setError('');setBusy(false);setOpen(false);setEditing(null);setRemoving(null);setReview('');setConsent(false);setAutoRestore(false);createId.current=crypto.randomUUID();void refresh();return()=>{epoch.current++;};},[refresh]);
  useEffect(()=>{
    const sync=()=>{setManualRun(readManualScheduleRun(sessionId));setAbsentManualId('');};
    const onStorage=(event:StorageEvent)=>{if(event.key===manualScheduleRunKey(sessionId))sync();};
    sync();setManualNotice('');
    window.addEventListener('storage',onStorage);
    return()=>window.removeEventListener('storage',onStorage);
  },[sessionId]);
  useEffect(()=>{if(autoRestore&&(!state?.snapshot?.canRestore||mode!=='continue')){setAutoRestore(false);createId.current=crypto.randomUUID();}},[autoRestore,mode,state?.snapshot?.canRestore]);
  const hasActive=state?.schedules?.some(s=>s.state==='active')||state?.runs?.some(r=>r.state==='submitted'||r.state==='dispatching');
  useEffect(()=>{if(!visible||!hasActive)return;const timer=setInterval(()=>{void refresh();},15000);const wake=()=>{void refresh();};document.addEventListener('visibilitychange',wake);return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',wake);};},[visible,hasActive,refresh]);
  const waitForList=async(generation:number)=>{
    if(listRequest.current){
      setWaitingForList(true);
      await listRequest.current;
    }
    if(generation!==epoch.current)return false;
    setWaitingForList(false);
    return true;
  };
  const run=async(body:WorkroomScheduleRequest)=>{
    if(pending.current||busy)return;
    const generation=epoch.current;pending.current=true;setBusy(true);setError('');
    try{
      if(!await waitForList(generation))return;
      if(body.operation==='run-now'){
        const original=readManualScheduleRun(sessionId);
        if(original&&original.requestId!==body.requestId){setManualRun(original);return;}
        saveManualScheduleRun(sessionId,body);setManualRun(body);setAbsentManualId('');setManualNotice('');
      }
      const result=await request(body);
      if(body.operation==='run-now'&&result.run?.scheduleId===body.id)clearManualScheduleRun(sessionId,body);
      if(generation!==epoch.current)return;
      if(body.operation==='run-now')setManualRun(readManualScheduleRun(sessionId));
      if(body.operation==='remove')setRemoving(null);if(body.operation==='create'||body.operation==='edit'){setEditing(null);setOpen(false);setConsent(false);setAutoRestore(false);createId.current=crypto.randomUUID();}if(body.operation==='review')setReview('');
    }
    catch(e){if(generation===epoch.current)setError(e instanceof Error?e.message:'예약 요청 결과를 확인하세요. 같은 실행은 자동으로 다시 보내지 않습니다.');}
    finally{if(generation===epoch.current){pending.current=false;setBusy(false);void refresh(true);}}
  };
  const checkManualRun=async(original:PendingManualScheduleRun)=>{
    if(pending.current||busy)return;
    const generation=epoch.current;pending.current=true;setBusy(true);setError('');setManualNotice('');
    try{
      if(!await waitForList(generation))return;
      const {run:receipt}=await request({operation:'run-status',sessionId,id:original.id,requestId:original.requestId});
      if(receipt?.scheduleId===original.id)clearManualScheduleRun(sessionId,original);
      if(generation!==epoch.current)return;
      if(receipt?.scheduleId===original.id){setManualRun(readManualScheduleRun(sessionId));setManualNotice(`원래 실행 기록 · ${runNames[receipt.state]}`);}
      else if(receipt===null)setAbsentManualId(original.requestId);
      else throw Error('원래 예약의 실행 영수증을 확인하지 못했습니다.');
    }catch(e){if(generation===epoch.current)setError(e instanceof Error?e.message:'원래 예약의 실행 영수증을 확인하지 못했습니다.');}
    finally{if(generation===epoch.current){pending.current=false;setBusy(false);void refresh(true);}}
  };
  const beginEdit=(schedule:WorkroomSchedule)=>{
    const previous=open&&editing?.id===schedule.id?editing:null;
    const keepDraft=(draft:string,field:(row:WorkroomSchedule)=>string)=>previous&&draft!==field(previous)?draft:field(schedule);
    setTitle(keepDraft(title,row=>row.title));
    setPrompt(keepDraft(prompt,row=>row.prompt));
    setNext(keepDraft(next,row=>scheduleLocalDateInput(row.nextAt)));
    setEnd(keepDraft(end,row=>scheduleLocalDateInput(row.expiresAt)));
    setMinutes(keepDraft(minutes,row=>String(row.intervalMs/60_000)));
    setLimit(keepDraft(limit,row=>String(row.maxRuns)));
    setMode(schedule.mode);setEditing(schedule);setOpen(true);setRemoving(null);setConsent(false);setAutoRestore(false);setError('');
  };
  const currentEdit=editing?state?.schedules?.find(s=>s.id===editing.id):undefined;
  const editChanged=!!editing&&currentEdit?.revision!==editing.revision;
  const staleEditMessage=currentEdit&&editable(currentEdit)
    ?'예약이 변경되었습니다. 아래 예약에서 최신 내용을 확인하고 수정을 다시 선택하세요. 작성한 초안은 유지됩니다.'
    :'이 예약은 더 이상 수정할 수 없습니다. 작성한 초안을 복사할 수 있습니다.';
  const submit=()=>{
    if(editChanged||!consent)return;
    const values={sessionId,title,prompt,nextAt:scheduleTimeFromInput(next,editing?.nextAt),expiresAt:scheduleTimeFromInput(end,editing?.expiresAt),intervalMs:Number(minutes)*60_000,
      maxRuns:Number(minutes)===0?(editing?.runCount??0)+1:Number(limit),consent:true as const};
    if(editing){void run({...values,operation:'edit',id:editing.id,expectedRevision:editing.revision});return;}
    void run({...values,operation:'create',id:createId.current,mode,...(autoRestore&&mode==='continue'&&state?.snapshot?.canRestore?{autoRestore:true as const}:{})});
  };
  const archivedRuns=state?.runs?.filter(r=>!state.schedules?.some(schedule=>schedule.id===r.scheduleId))??[];
  const manualAbsent=!!manualRun&&manualRun.requestId===absentManualId;
  const canRetryManual=manualAbsent&&state?.schedules?.some(s=>s.id===manualRun.id&&s.state==='active'&&s.revision===manualRun.expectedRevision)===true;
  const createBlocked=busy?'':scheduleCreateBlockedReason(state,!!error);
  const submitBlocked=busy||editChanged||!state?.snapshot?'':scheduleSubmitBlockedReason(state.snapshot.binding.model,consent);
  const runRow=(r:WorkroomScheduleRun)=><li key={r.id} className="rounded-lg border border-[var(--line)] p-2"><p>{date(r.startedAt)} · {runNames[r.state]}</p><p>{r.reason}</p><button type="button" className={button+' mt-2'} onClick={()=>onOpen(r.sessionId)}>실행 대화 열기</button>{r.state==='unknown'&&<div className="mt-2"><label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={review===r.id} onChange={e=>setReview(e.target.checked?r.id:'')}/>실제 작업 결과를 확인했습니다. 이 실행은 다시 보내지 않습니다.</label><button type="button" className={button} disabled={busy||review!==r.id} onClick={()=>void run({operation:'review',runId:r.id,confirmed:true})}>결과 확인 완료</button></div>}</li>;
  return <section data-testid="workroom-schedule-card" className="my-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 text-[var(--ink)]" aria-label="워크룸 예약 관리">
    <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-semibold">예약 관리{state?.schedules?.length?` · ${state.schedules.length}개`:''}</span><div className="flex flex-wrap gap-2">{onShowAll&&<button type="button" className={button} data-testid="workroom-schedule-show-all" onClick={onShowAll}>모든 자동화</button>}<button type="button" className={button} onClick={()=>void refresh()} disabled={busy}>새로 고침</button><button type="button" className={button} aria-expanded={open} disabled={busy||!state?.enabled||!state.snapshot} aria-describedby={createBlocked?`schedule-create-blocked-${sessionId}`:undefined} onClick={()=>{
      if(editing){setTitle('');setPrompt('');setConsent(false);setAutoRestore(false);setNext(scheduleLocalDateInput(Date.now()+3600_000));setEnd(scheduleLocalDateInput(Date.now()+86400_000));setMinutes('0');setLimit('1');setMode('continue');createId.current=crypto.randomUUID();}
      setEditing(null);setRemoving(null);setOpen(editing?true:!open);
    }}>예약 만들기</button>{onClose&&<button type="button" className={button} data-testid="workroom-schedule-close" aria-label="예약 관리 닫기" onClick={onClose}>닫기</button>}</div></div>
    {createBlocked&&<p id={`schedule-create-blocked-${sessionId}`} className="mt-2 text-sm text-[var(--text-muted)]" data-testid="workroom-schedule-create-blocked">{createBlocked}</p>}
    {(open||!!state?.schedules?.length)&&<p className="mt-2 text-sm text-[var(--text-muted)]">이 Mac과 AgentsToZ가 켜져 있어야 실행됩니다. 작업·입력·승인 대기 중에는 보내지 않습니다. 일시정지·종료는 진행 중인 AI 작업을 취소하지 않습니다.</p>}
    {state?.problem&&<p className="mt-2 text-sm" role="status">{state.problem}</p>}
    {waitingForList&&<p className="mt-2 text-sm" role="status">예약 목록을 확인한 뒤 요청을 처리합니다.</p>}
    {error&&<p className="mt-2 text-sm" role="alert">{error}</p>}
    {manualNotice&&<p className="mt-2 text-sm" role="status">{manualNotice}</p>}
    {manualRun&&<div className="mt-2 space-y-2">
      <p className="text-sm" role="status">{manualAbsent?'원래 요청의 실행 기록이 아직 없습니다.':'원래 예약 실행의 결과를 확인하세요.'}</p>
      <button type="button" className={button} disabled={busy} onClick={()=>void checkManualRun(manualRun)}>같은 실행 결과 확인</button>
      {canRetryManual&&<button type="button" className={button} disabled={busy} onClick={()=>void run(manualRun)}>같은 실행 다시 요청</button>}
      {manualAbsent&&state&&!canRetryManual&&<button type="button" className={button} disabled={busy} onClick={()=>{clearManualScheduleRun(sessionId,manualRun);setManualRun(readManualScheduleRun(sessionId));}}>확인 닫기</button>}
    </div>}
    {open&&state?.snapshot&&<form className="mt-3 grid gap-3" onSubmit={event=>{event.preventDefault();submit();}}>
      <fieldset className="contents" disabled={busy}>
      {editChanged&&<p role="status">{staleEditMessage}</p>}
      {editing&&<h3 className="text-sm font-semibold">예약 수정 · {editing.title}</h3>}
      <p className="text-sm">대상: {state.snapshot.binding.agent} · {state.snapshot.binding.model||'모델 확인 필요'} · {state.snapshot.binding.accountId} · {state.snapshot.binding.bypass?'기존 워크룸은 승인 우회 모드':'일반 승인 모드'}</p>
      <label className="text-sm">예약 이름<input className={field} value={title} onChange={e=>{setTitle(e.target.value);createId.current=crypto.randomUUID();}} required maxLength={100}/></label>
      <label className="text-sm">예약할 작업<textarea aria-label="예약할 작업" className={field} rows={3} value={prompt} onChange={e=>{setPrompt(e.target.value);createId.current=crypto.randomUUID();}} required/></label>
      <label className="text-sm">실행 위치<select className={field} disabled={!!editing} value={mode} onChange={e=>{setMode(e.target.value as typeof mode);setAutoRestore(false);createId.current=crypto.randomUUID();}}><option value="continue">이 대화 이어가기</option><option value="new-conversation" disabled={!state.snapshot.canStartNew}>매번 별도 새 대화 · 일반 승인 모드</option></select></label>
      {!editing&&mode==='continue'&&state.snapshot.canRestore&&<div><label className="flex min-h-11 items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={autoRestore} onChange={e=>{setAutoRestore(e.target.checked);createId.current=crypto.randomUUID();}}/>종료된 이 대화의 자동 복원을 허용합니다.</label><p className="text-sm text-[var(--text-muted)]">호스트를 다시 시작한 뒤 원래 대화를 증명할 수 없으면 예약이 중단될 수 있습니다.</p></div>}
      <div className="grid gap-3 sm:grid-cols-2"><label className="min-w-0 text-sm">다음 실행<input type="datetime-local" className={field} value={next} onChange={e=>{setNext(e.target.value);createId.current=crypto.randomUUID();}} required/></label><label className="min-w-0 text-sm">종료 시각<input type="datetime-local" className={field} value={end} onChange={e=>{setEnd(e.target.value);createId.current=crypto.randomUUID();}} required/></label></div>
      <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm">반복 간격(분, 0이면 한 번)<input type="number" min="0" max="10080" className={field} value={minutes} onChange={e=>{setMinutes(e.target.value);createId.current=crypto.randomUUID();}} required/></label>{Number(minutes)>0&&<label className="text-sm">최대 실행 횟수<input type="number" min="1" max="100" className={field} value={limit} onChange={e=>{setLimit(e.target.value);createId.current=crypto.randomUUID();}} required/></label>}</div>
      <p className="text-sm text-[var(--text-muted)]">최대 30일, 예약별 24시간에 8회까지 실행합니다. Mac이 잠들어 놓친 실행은 한 번으로 합칩니다. 터미널·계정·모델이 바뀌면 다시 확인해야 합니다.</p>
      <label className="flex min-h-11 items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={consent} onChange={e=>setConsent(e.target.checked)}/>이 대상과 작업을 지정한 시각·횟수 안에서 실행하도록 허용합니다.</label>
      <button type="submit" className={button} disabled={busy||editChanged||!consent||!state.snapshot.binding.model} aria-describedby={submitBlocked?`schedule-submit-blocked-${sessionId}`:undefined}>{editing?'수정 저장':'예약 켜기'}</button>
      {submitBlocked&&<p id={`schedule-submit-blocked-${sessionId}`} className="text-sm text-[var(--text-muted)]" data-testid="workroom-schedule-submit-blocked">{submitBlocked}</p>}
      {editing&&<button type="button" className={button} disabled={busy} onClick={()=>{setOpen(false);setConsent(false);}}>수정 취소</button>}
      </fieldset>
    </form>}
    <div className="mt-3 space-y-2">{state?.schedules?.map(s=><details key={s.id} className="rounded-lg border border-[var(--line)] p-3"><summary className="cursor-pointer text-sm"><strong>{s.title}</strong> · {stateNames[s.state]} · {s.runCount}/{s.maxRuns}회{s.state==='active'?` · 다음 ${date(s.nextAt)}`:''}</summary>
      <p className="mt-2 whitespace-pre-wrap break-words text-sm">{s.prompt}</p><p className="mt-2 text-sm" role="status">{s.reason}</p>
      <p className="mt-1 text-xs text-[var(--text-muted)]">{s.mode==='continue'?'같은 대화':'별도 새 대화'}{s.autoRestore?' · 종료된 대화 자동 복원 허용':''} · 종료 {date(s.expiresAt)}</p>
      <div className="mt-2 flex flex-wrap gap-2"><button type="button" className={button} onClick={()=>onOpen(s.currentSessionId||s.binding.sessionId)}>대화 열기</button>
        {s.state==='active'?<><button type="button" className={button} disabled={busy||!!manualRun} onClick={()=>void run({operation:'run-now',id:s.id,expectedRevision:s.revision,requestId:crypto.randomUUID()})}>지금 실행</button><button type="button" className={button} disabled={busy} onClick={()=>void run({operation:'pause',id:s.id,expectedRevision:s.revision})}>일시정지</button></>:['paused','needs-human'].includes(s.state)&&<button type="button" className={button} disabled={busy} onClick={()=>void run({operation:'resume',id:s.id,expectedRevision:s.revision,consent:true})}>확인 후 다시 켜기</button>}
        {editable(s)&&<button type="button" className={button} disabled={busy||!state.enabled||!state.snapshot} title={createBlocked||undefined} aria-describedby={createBlocked?`schedule-create-blocked-${sessionId}`:undefined} onClick={()=>beginEdit(s)}>수정</button>}
        <button type="button" className={button} disabled={busy} onClick={()=>{setRemoving(s);setError('');}}>예약 제거</button>
        {editable(s)&&<button type="button" className={button} disabled={busy} onClick={()=>void run({operation:'stop',id:s.id,expectedRevision:s.revision})}>예약 종료</button>}
      </div>
      {removing?.id===s.id&&removing.revision!==s.revision&&<p role="status" className="mt-2 text-sm">예약이 변경되었습니다. 현재 내용을 확인하고 예약 제거를 다시 선택하세요.</p>}
      {removing?.id===s.id&&removing.revision===s.revision&&<div className="mt-2 space-y-2" aria-label="예약 제거 확인">
        <p className="text-sm">「{removing.title}」 예약을 제거할까요? 이후 예약 실행은 중단되며, 이미 시작된 작업과 실행 기록은 계속 확인할 수 있습니다.</p>
        <button type="button" className={button} disabled={busy} onClick={()=>void run({operation:'remove',id:removing.id,sessionId,expectedRevision:removing.revision,confirmed:true})}>제거 확인</button>
        <button type="button" className={button} disabled={busy} onClick={()=>setRemoving(null)}>취소</button>
      </div>}
      <ol className="mt-3 space-y-2 text-sm" aria-label={`${s.title} 실행 기록`}>{state.runs?.filter(r=>r.scheduleId===s.id).map(runRow)}</ol>
    </details>)}</div>
    {archivedRuns.length>0&&<details className="mt-3 rounded-lg border border-[var(--line)] p-3"><summary className="cursor-pointer text-sm">제거한 예약의 실행 기록 · {archivedRuns.length}건</summary><ol className="mt-2 space-y-2">{archivedRuns.map(runRow)}</ol></details>}
  </section>;
}
