import React,{useCallback,useEffect,useRef,useState} from 'react';
import type {AgentsToZBotRoutine} from './agentstozBotRoutines';
import {confirmAction} from './confirmAction';

/**
 * 아젠투지봇 루틴 (src/agentstozBotRoutines.ts) inside the chat window: what this bot does on its own at set times.
 * Every run goes out through the chat window's send and its answer lands in the routine's conversation. A run whose
 * outcome is unknown stops the routine at 「확인 필요」; turning it on again is the person's call, never automatic.
 */
type Request=(body:unknown)=>Promise<any>;
type BotRef={botId:string;name:string;revision:number;enabled:boolean};
type Repeat='once'|'hourly'|'daily'|'weekly';
const HOUR=3_600_000,DAY=24*HOUR;
const REPEAT_MS:Record<Repeat,number>={once:0,hourly:HOUR,daily:DAY,weekly:7*DAY};
const REPEAT_TEXT:Record<Repeat,string>={once:'한 번',hourly:'매시간',daily:'매일',weekly:'매주'};
const ROUTINES_MS=15_000,PROMPT_BYTES=4000,LIFETIME_DAYS=30;
const STATE_TEXT:Record<AgentsToZBotRoutine['state'],string>={active:'켜짐',paused:'일시정지',stopped:'끝냄',expired:'기간 끝',finished:'마침',['needs-human']:'확인 필요'};
const RUN_TEXT:Record<NonNullable<AgentsToZBotRoutine['lastRun']>['state'],string>={sending:'보내는 중',written:'보냄',['not-sent']:'보내지 않음',unknown:'보냈는지 확인 필요'};
const LIVE=new Set(['active','paused','needs-human']);
const pad=(n:number)=>String(n).padStart(2,'0');
/** `<input type="datetime-local">` value in this Mac's time zone. */
const localInput=(ms:number)=>{const d=new Date(ms);return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;};
const localDate=(ms:number)=>localInput(ms).slice(0,10);
const when=(ms:number)=>new Date(ms).toLocaleString('ko-KR',{month:'long',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit'});
const repeatOf=(ms:number)=>{const key=(Object.keys(REPEAT_MS) as Repeat[]).find(k=>REPEAT_MS[k]===ms);return key?REPEAT_TEXT[key]:`${Math.round(ms/60_000)}분마다`;};
const readable=(error:unknown,fallback:string)=>{const message=error instanceof Error?error.message:'';return /[가-힣]/.test(message)?message:fallback;};
const utf8Length=(text:string)=>new TextEncoder().encode(text).length;
type Form={id:string;title:string;prompt:string;first:string;repeat:Repeat;until:string;maxRuns:number;consent:boolean};
const freshForm=(now:number):Form=>{
  const next=new Date(now);next.setMinutes(0,0,0);next.setHours(next.getHours()+1);
  return {id:'routine_'+crypto.randomUUID().replaceAll('-',''),title:'',prompt:'',first:localInput(next.getTime()),repeat:'daily',until:localDate(now+7*DAY),maxRuns:7,consent:false};
};

/** How many times a repeating form would run before its end date, so 「매일 · 최대 30회」 never quietly stops after a week. */
export function routineRunsBefore(form:{first:string;repeat:Repeat;until:string}):{count:number;end:string}|null{
  const start=new Date(form.first).getTime(),until=new Date(form.until+'T23:59:00').getTime(),step=REPEAT_MS[form.repeat];
  if(!Number.isFinite(start)||!Number.isFinite(until)||!step||until<start)return null;
  return {count:Math.floor((until-start)/step)+1,end:new Date(until).toLocaleDateString('ko-KR',{month:'long',day:'numeric'})};
}

/** `onShowAll` opens 「자동화 · 이 Mac」 (src/AutomationsPanel.tsx): every bot's routines with the workroom schedules. */
export function AgentsToZBotRoutinesPanel({bot,request,onOpenConversation,onClose,onShowAll}:{bot:BotRef;request:Request;onOpenConversation:(conversationId:string)=>void;onClose:()=>void;onShowAll?:()=>void}){
  const [routines,setRoutines]=useState<AgentsToZBotRoutine[]|null>(null),[problem,setProblem]=useState(''),[busy,setBusy]=useState<string|null>(null);
  // Why a change (「지금 실행」 to a busy bot, say) did not happen: kept until the next change, not cleared by the list read that follows it.
  const [changeProblem,setChangeProblem]=useState('');
  const [form,setForm]=useState<Form|null>(null),[formProblem,setFormProblem]=useState('');
  const alive=useRef(true);useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const load=useCallback(async()=>{
    try{const r=await request({action:'routines',bot:{botId:bot.botId}});if(!alive.current)return;setRoutines(Array.isArray(r.routines)?r.routines:[]);setProblem('');}
    catch(e){if(alive.current)setProblem(readable(e,'루틴을 읽지 못했습니다. 잠시 뒤 다시 읽습니다.'));}
  },[bot.botId,request]);
  useEffect(()=>{setRoutines(null);setForm(null);void load();const timer=setInterval(()=>void load(),ROUTINES_MS);return()=>clearInterval(timer);},[load]);

  const change=async(r:AgentsToZBotRoutine,kind:'pause'|'resume'|'stop'|'run-now')=>{
    if(busy)return;
    if(kind==='stop'&&!await confirmAction(`「${r.title}」 루틴을 끝낼까요? 끝낸 루틴은 다시 켤 수 없고, 기록과 대화는 남습니다.`))return;
    if(kind==='resume'&&!await confirmAction(r.state==='needs-human'
      ?`「${r.title}」의 지난 실행 결과와 봇 설정을 확인했나요? 다시 켜면 지금 봇 설정으로 다음 때부터 이어집니다.`
      :`「${r.title}」 루틴을 지금 봇 설정으로 다시 켤까요?`))return;
    setBusy(r.id);setChangeProblem('');
    try{
      const result=await request({action:'routine-change',bot:{id:r.id,expectedRevision:r.revision,change:kind,...(kind==='resume'?{consent:true}:{})}});
      if(!alive.current)return;setRoutines(list=>list?.map(entry=>entry.id===r.id?result.routine:entry)??list);
    }catch(e){if(alive.current){setChangeProblem(readable(e,'루틴을 바꾸지 못했습니다. 목록을 다시 읽습니다.'));void load();}}
    finally{if(alive.current)setBusy(null);}
  };

  const create=async()=>{
    if(!form||busy)return;
    const nextAt=new Date(form.first).getTime(),intervalMs=REPEAT_MS[form.repeat];
    const until=new Date(form.until+'T23:59:00').getTime();
    // A one-time routine has a day to go out (bounded by the 30-day limit).
    const expiresAt=intervalMs===0?Math.min(nextAt+DAY,Date.now()+LIFETIME_DAYS*DAY-60_000):until;
    if(!Number.isFinite(nextAt)||!Number.isFinite(expiresAt)){setFormProblem('첫 실행 시각과 끝나는 날을 확인하세요.');return;}
    setBusy('create');setFormProblem('');
    try{
      const r=await request({action:'routine-create',bot:{id:form.id,botId:bot.botId,botRevision:bot.revision,title:form.title.trim(),prompt:form.prompt,
        nextAt,intervalMs,expiresAt,maxRuns:intervalMs===0?1:form.maxRuns,consent:form.consent}});
      if(!alive.current)return;setForm(null);setRoutines(list=>[...(list??[]).filter(entry=>entry.id!==r.routine.id),r.routine]);
    }catch(e){if(alive.current)setFormProblem(readable(e,'루틴을 만들지 못했습니다. 같은 내용으로 다시 누르면 같은 루틴으로 다시 확인합니다.'));}
    finally{if(alive.current)setBusy(null);}
  };

  const live=routines?.filter(r=>LIVE.has(r.state))??[],ended=routines?.filter(r=>!LIVE.has(r.state))??[];
  const promptBytes=form?utf8Length(form.prompt.trim()):0;
  const ready=!!form&&!!form.title.trim()&&!!form.prompt.trim()&&promptBytes<=PROMPT_BYTES&&form.consent&&!!form.first;
  const row=(r:AgentsToZBotRoutine)=><li key={r.id} className="botchat-routine" data-testid="bot-chat-routine" data-state={r.state}>
    <div className="botchat-routine__head">
      <span className="botchat-routine__title">{r.title}</span>
      <span className={`botchat-routine__state botchat-routine__state--${r.state}`}>{STATE_TEXT[r.state]}</span>
    </div>
    <p className="botchat-routine__meta">{repeatOf(r.intervalMs)} · {r.runCount}/{r.maxRuns}회{r.state==='active'?` · 다음 ${when(r.nextAt)}`:''}{r.intervalMs>0?` · ${when(r.expiresAt)}까지`:''}</p>
    <p className="botchat-routine__prompt">{r.prompt}</p>
    <p className="botchat-routine__reason" data-testid="bot-chat-routine-reason">{r.reason}{r.lastRun?` (지난 실행 ${when(r.lastRun.at)} · ${RUN_TEXT[r.lastRun.state]})`:''}</p>
    <div className="botchat-routine__actions">
      {r.conversationId&&<button type="button" className="botchat-link" data-testid="bot-chat-routine-conversation" onClick={()=>onOpenConversation(r.conversationId!)}>대화 보기</button>}
      {r.state==='active'&&<button type="button" className="botchat-button" data-testid="bot-chat-routine-run-now" disabled={!!busy||!bot.enabled} onClick={()=>void change(r,'run-now')}>지금 실행</button>}
      {r.state==='active'&&<button type="button" className="botchat-button" data-testid="bot-chat-routine-pause" disabled={!!busy} onClick={()=>void change(r,'pause')}>일시정지</button>}
      {(r.state==='paused'||r.state==='needs-human')&&<button type="button" className="botchat-button" data-testid="bot-chat-routine-resume" disabled={!!busy||!bot.enabled} onClick={()=>void change(r,'resume')}>다시 켜기</button>}
      {LIVE.has(r.state)&&<button type="button" className="botchat-button" data-testid="bot-chat-routine-stop" disabled={!!busy} onClick={()=>void change(r,'stop')}>끝내기</button>}
    </div>
  </li>;

  return <section className="botchat-memory botchat-routines" aria-label={`${bot.name}의 루틴`} data-testid="bot-chat-routines-panel">
    <p className="botchat-memory__hint">정한 때마다 이 봇에게 보낼 요청입니다. 봇이 일하는 중이거나 답을 기다리면 끝난 뒤에 보내고, 보냈는지 모르는 실행은 다시 보내지 않고 멈춥니다. 이 Mac에서 앱이 켜져 있을 때만 돕니다.</p>
    {problem&&<p role="alert" className="botchat-note botchat-note--alert" data-testid="bot-chat-routines-problem">{problem}</p>}
    {changeProblem&&<p role="alert" className="botchat-note botchat-note--alert" data-testid="bot-chat-routine-change-problem">{changeProblem}</p>}
    {routines===null&&!problem&&<p className="botchat-note">불러오는 중…</p>}
    {routines?.length===0&&!form&&<p className="botchat-note" data-testid="bot-chat-routines-empty">아직 루틴이 없습니다. 예: 매일 아침 9시에 커뮤니티 기기 상태를 세 줄로 정리해.</p>}
    {live.length>0&&<ul className="botchat-routines__list">{live.map(row)}</ul>}
    {ended.length>0&&<details className="botchat-routines__ended"><summary>끝난 루틴 {ended.length}개</summary><ul className="botchat-routines__list">{ended.map(row)}</ul></details>}
    {form&&<div className="botchat-routines__form" data-testid="bot-chat-routine-form">
      <label className="botchat-routines__field">이름
        <input className="botchat-routines__input" data-testid="bot-chat-routine-title" maxLength={100} value={form.title} onChange={e=>setForm({...form,title:e.target.value})} placeholder="예: 아침 정리"/></label>
      <label className="botchat-routines__field">할 일
        <textarea className="botchat-routines__input" data-testid="bot-chat-routine-prompt" rows={3} value={form.prompt} onChange={e=>setForm({...form,prompt:e.target.value})} placeholder="봇에게 말하듯 적으세요. 예: 어젯밤 커뮤니티 기기 상태를 세 줄로 정리해"/></label>
      <div className="botchat-routines__grid">
        <label className="botchat-routines__field">첫 실행
          <input type="datetime-local" className="botchat-routines__input" data-testid="bot-chat-routine-first" value={form.first} onChange={e=>setForm({...form,first:e.target.value})}/></label>
        <label className="botchat-routines__field">반복
          <select className="botchat-routines__input" data-testid="bot-chat-routine-repeat" value={form.repeat} onChange={e=>setForm({...form,repeat:e.target.value as Repeat})}>
            {(Object.keys(REPEAT_TEXT) as Repeat[]).map(key=><option key={key} value={key}>{REPEAT_TEXT[key]}</option>)}</select></label>
        {form.repeat!=='once'&&<label className="botchat-routines__field">끝나는 날
          <input type="date" className="botchat-routines__input" data-testid="bot-chat-routine-until" value={form.until} max={localDate(Date.now()+(LIFETIME_DAYS-1)*DAY)} onChange={e=>setForm({...form,until:e.target.value})}/></label>}
        {form.repeat!=='once'&&<label className="botchat-routines__field">최대 횟수
          <input type="number" className="botchat-routines__input" data-testid="bot-chat-routine-max" min={1} max={100} value={form.maxRuns} onChange={e=>setForm({...form,maxRuns:Math.max(1,Math.min(100,Number(e.target.value)||1))})}/></label>}
      </div>
      {form.repeat!=='once'&&(()=>{const runs=routineRunsBefore(form);return runs===null?null:<p className="botchat-routines__hint" data-testid="bot-chat-routine-runs">
        {runs.count<form.maxRuns?`이 설정이면 ${runs.count}번 실행하고 ${runs.end}에 끝납니다(끝나는 날이 먼저 옵니다).`:`이 설정이면 ${form.maxRuns}번 실행하고 끝납니다(최대 횟수가 먼저 찹니다).`}</p>;})()}
      <label className="botchat-routines__consent"><input type="checkbox" data-testid="bot-chat-routine-consent" checked={form.consent} onChange={e=>setForm({...form,consent:e.target.checked})}/>
        {bot.name}이(가) 정한 때마다 이 요청을 받아 일하는 데 동의합니다. 지금 봇 설정(도구·승인 방식)대로 일하고, 설정을 바꾸면 루틴은 멈춥니다.</label>
      <div className="botchat-memory__row">
        <span className={`botchat-memory__count${promptBytes>PROMPT_BYTES?' botchat-memory__count--over':''}`}>{promptBytes.toLocaleString('en-US')} / {PROMPT_BYTES.toLocaleString('en-US')}바이트</span>
        <button type="button" className="botchat-button" onClick={()=>{setForm(null);setFormProblem('');}}>취소</button>
        <button type="button" className="botchat-button botchat-button--send" data-testid="bot-chat-routine-create" disabled={!ready||!!busy||!bot.enabled} onClick={()=>void create()}>만들기</button>
      </div>
      {formProblem&&<p role="alert" className="botchat-note botchat-note--alert" data-testid="bot-chat-routine-problem">{formProblem}</p>}
    </div>}
    <div className="botchat-memory__row">
      {!form&&<button type="button" className="botchat-button botchat-button--send" data-testid="bot-chat-routine-new" disabled={!bot.enabled} onClick={()=>{setForm(freshForm(Date.now()));setFormProblem('');}}>새 루틴</button>}
      {onShowAll&&<button type="button" className="botchat-button" data-testid="bot-chat-routine-show-all" onClick={onShowAll}>모든 자동화</button>}
      <button type="button" className="botchat-button" onClick={onClose}>닫기</button>
    </div>
  </section>;
}
