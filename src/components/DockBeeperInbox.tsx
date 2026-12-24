import React,{useEffect,useRef,useState} from 'react';
import {BEEPER_PROTOCOL,type BeeperState} from '../beeperProtocol';
import {localBeeperTransport,type BeeperTransport} from '../beeperLocalClient';
import type {BeeperQuestionView} from '../beeperLocalProtocol';
import {openWorkroomPopout} from '../workroomPopoutClient';
import {workroomPopoutTitle} from '../workroomPopout';
import './DockBeeperInbox.css';
const stateText:Record<BeeperState,string>={pending:'답변 대기',dispatching:'전달 결과 확인 중',unknown:'전달 결과 확인 필요 · 자동 재전송하지 않습니다', 'input-sent':'선택 키 전달됨 · 작업 결과는 워크룸에서 확인하세요',resolved:'질문 처리됨',superseded:'질문이 바뀌었습니다',expired:'답변 시간이 지났습니다',cancelled:'요청 취소됨'};
/** Local Workroom inbox. Mounting, opening and reading never call the realtime voice client. */
export function DockBeeperInbox({transport=localBeeperTransport,onOpenWorkroom,onOpenRooms}:{
  transport?:BeeperTransport;
  onOpenWorkroom?:(question:BeeperQuestionView)=>void;
  onOpenRooms?:()=>void;
}){
  const [open,setOpen]=useState(false),[questions,setQuestions]=useState<BeeperQuestionView[]|null>(null),[unavailable,setUnavailable]=useState(0),[error,setError]=useState(''),[busy,setBusy]=useState<string|null>(null),[selected,setSelected]=useState<string|null>(null);
  const generation=useRef(0),mounted=useRef(false),inflight=useRef(false),mutation=useRef(0),uncertain=useRef(new Set<string>());
  const currentRefresh=useRef<(()=>void)|null>(null);
  useEffect(()=>{
    mounted.current=true;const seq=++generation.current;let timer:ReturnType<typeof setTimeout>|undefined,stopped=false;
    const refresh=async()=>{
      clearTimeout(timer);if(stopped||document.hidden||inflight.current)return;
      inflight.current=true;
      const change=mutation.current;
      try{const result=await transport({operation:'list'});if(!stopped&&seq===generation.current&&change===mutation.current&&'questions' in result){setQuestions(previous=>{
        const next=result.questions.map(q=>uncertain.current.has(q.id)&&q.state==='pending'?{...q,state:'unknown' as const}:q);
        for(const q of previous??[])if(q.state!=='pending'&&!next.some(n=>n.id===q.id)&&next.length<24)next.push(q);return next;
      });setUnavailable(result.unavailable);setError('');}}
      catch{if(!stopped&&seq===generation.current)setError('삐삐함을 확인하지 못했습니다.');}
      finally{
        inflight.current=false;
        if(!stopped&&!document.hidden)timer=setTimeout(()=>void refresh(),5000);
        // StrictMode or a new transport can replace this effect while its read is pending.
        // Hand observation to the current effect only after releasing the one-request slot.
        else if(stopped&&mounted.current)currentRefresh.current?.();
      }
    };
    const resume=()=>void refresh();currentRefresh.current=resume;
    const visible=()=>{clearTimeout(timer);if(!document.hidden)void refresh();};document.addEventListener('visibilitychange',visible);void refresh();
    return()=>{stopped=true;mounted.current=false;++generation.current;if(currentRefresh.current===resume)currentRefresh.current=null;clearTimeout(timer);document.removeEventListener('visibilitychange',visible);};
  },[transport]);
  const active=questions?.find(q=>q.id===selected),count=questions?.filter(q=>q.state==='pending').length??0;
  const requiresReview=unavailable>0||questions?.some(q=>q.state==='unknown'||q.state==='dispatching');
  const reply=async(question:BeeperQuestionView,optionId:string)=>{
    if(busy||question.state!=='pending')return;++mutation.current;setBusy(question.id);setError('');const seq=generation.current;
    try{
      const result=await transport({operation:'reply',reply:{protocolVersion:BEEPER_PROTOCOL,attentionRequestId:question.id,expectedRevision:question.revision,responseId:crypto.randomUUID(),answer:{kind:'option',optionId}}});
      if(mounted.current&&seq===generation.current&&'receipt' in result){++mutation.current;setQuestions(list=>list?.map(q=>q.id===result.receipt.id?{...q,...result.receipt}:q)??null);}
    }catch{
      // The request may already have made its input. Re-read the same question; never resend automatically.
      if(mounted.current&&seq===generation.current){++mutation.current;uncertain.current.add(question.id);setQuestions(list=>list?.map(q=>q.id===question.id?{...q,state:'unknown'}:q)??null);setError('전달 결과를 받지 못했습니다. 원래 워크룸을 확인하세요. 자동으로 다시 보내지 않습니다.');}
    }finally{if(mounted.current&&seq===generation.current)setBusy(null);}
  };
  const checkReceipt=async(question:BeeperQuestionView)=>{
    if(busy)return;++mutation.current;setBusy(question.id);setError('');const seq=generation.current;
    try{
      const result=await transport({operation:'receipt',id:question.id});
      if(mounted.current&&seq===generation.current&&'receipt' in result){
        ++mutation.current;
        // A pending read is not proof the original unanswered request made no input. Never re-enable its answer.
        const receipt=result.receipt,state=receipt.state==='pending'?'unknown':receipt.state;
        if(receipt.id!==question.id||receipt.revision<question.revision)throw Error('stale receipt');
        setQuestions(list=>list?.map(q=>q.id===question.id?{...q,revision:receipt.revision,state}:q)??null);
        if(state==='unknown'||state==='dispatching')setError('전달 결과가 아직 확정되지 않았습니다. 원래 워크룸에서 확인하세요.');
      }
    }catch{if(mounted.current&&seq===generation.current)setError('전달 상태를 확인하지 못했습니다. 원래 워크룸에서 확인하세요.');}
    finally{if(mounted.current&&seq===generation.current)setBusy(null);}
  };
  const openRoom=(question:BeeperQuestionView)=>{
    if(onOpenWorkroom){onOpenWorkroom(question);return;}
    const agent=question.agent;
    if(agent!=='codex'&&agent!=='claude'&&agent!=='hermes'&&agent!=='agy'){setError('현재 프로젝트의 원래 워크룸에서 전달 결과를 확인하세요.');return;}
    void openWorkroomPopout({targetId:question.targetId,sessionId:question.sessionId,agent,bypassPermissions:false},workroomPopoutTitle(question.label,agent)).catch(()=>{if(mounted.current)setError('원래 워크룸을 열지 못했습니다. 프로젝트에서 해당 세션을 확인하세요.');});
  };
  return <section className="az-beeper" aria-label="아젠투지 삐삐" data-testid="beeper-inbox">
    <button type="button" className="az-beeper__toggle" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>삐삐함 <span>{error||requiresReview?'확인 필요':questions===null?'확인 중':count}</span></button>
    {open&&<div className="az-beeper__panel" onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();setOpen(false);}}}>
      <strong>아젠투지 삐삐</strong><p>이 기기의 워크룸에서 내 답을 기다리는 질문입니다.</p>
      {error&&<p role="alert">{error}</p>}{unavailable>0&&<p role="status">질문 {unavailable}개의 프로젝트 연결을 확인하지 못했습니다.</p>}
      {questions===null?!error&&<p role="status">질문을 확인하고 있습니다.</p>:questions.length===0&&!error&&unavailable===0?<p>지금 답을 기다리는 질문이 없습니다.</p>:<ul>{questions.map(q=><li key={q.id}><button type="button" aria-pressed={selected===q.id} onClick={()=>setSelected(q.id)}>{q.label} · {q.agent==='unknown'?'세션 확인 필요':q.agent}<span>{stateText[q.state]}</span></button></li>)}</ul>}
      {active&&<article aria-label="받은 질문"><h3>{active.label}</h3><p>워크룸의 현재 화면</p><pre>{active.prompt}</pre><p role="status">{busy===active.id?'선택 키를 전달하고 있습니다…':stateText[active.state]}</p>
        <div className="az-beeper__options">{active.options.map(option=><button type="button" key={option.optionId} disabled={busy!==null||active.state!=='pending'} onClick={()=>void reply(active,option.optionId)}>{option.label}</button>)}</div>
        <p>번호 선택만 지원합니다. 글·인증 입력은 원래 워크룸에서 진행하세요.</p>
        {(active.state==='unknown'||active.state==='dispatching')&&<button type="button" disabled={busy!==null} onClick={()=>void checkReceipt(active)}>전달 상태 다시 확인</button>}
        <button type="button" onClick={()=>openRoom(active)}>원래 워크룸 열기</button>
      </article>}
      {onOpenRooms&&<button type="button" onClick={onOpenRooms}>아젠투지 대화 · 전체방 열기</button>}
    </div>}
  </section>;
}
