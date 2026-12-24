import React,{useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react';
import {DelegatedPhone,validatePhoneDraft,type PhoneDraft,type PhoneDriver} from '../delegatedPhone';
import {simulatedPhoneDriver} from '../delegatedPhoneSimulation';
import {useDeviceNotifyCallEnded} from '../useDeviceNotifyCallEnded';
import './DockDelegatedPhone.css';

const terminal=new Set(['review','ended','failed','unknown']);
export function DockDelegatedPhone({initial,close,driver,voiceBusy}:{initial:PhoneDraft;close():void;driver?:PhoneDriver;voiceBusy:boolean}){
  const [call]=useState(()=>new DelegatedPhone(driver??simulatedPhoneDriver()));
  const state=useSyncExternalStore(call.subscribe,call.snapshot,call.snapshot);
  const [draft,setDraft]=useState(initial),[note,setNote]=useState('');
  useDeviceNotifyCallEnded(state.phase,'practice');
  const transcript=useRef<HTMLOListElement>(null),follow=useRef(true);
  useEffect(()=>()=>call.dispose(),[call]);
  useLayoutEffect(()=>{const node=transcript.current;if(node&&follow.current)node.scrollTop=node.scrollHeight;},[state.captions]);
  const edit=(key:'name'|'number'|'purpose',value:string)=>setDraft(previous=>({...previous,[key]:value,...(key==='number'?{numberHint:undefined}:{})}));
  const plan=validatePhoneDraft(draft);
  return <section className="az-delegated-phone" aria-label="대신 전화">
    <header><strong>대신 전화</strong><span>모의 통화</span>
      {(terminal.has(state.phase)||state.phase==='human')&&<button type="button" onClick={close} aria-label="대신 전화 닫기">닫기</button>}
    </header>
    {state.phase==='review'?<form className="az-delegated-phone__body" onSubmit={e=>{e.preventDefault();if(!voiceBusy&&plan)void call.confirm(draft);}}>
      <p>실제 번호로 연결하지 않고 통화 흐름을 체험합니다.</p>
      <label>받는 사람<input value={draft.name} maxLength={80} autoFocus onChange={e=>edit('name',e.target.value)} placeholder="예: 식당 이름" required/></label>
      <label>전화번호<input value={draft.number} type="tel" maxLength={35} onChange={e=>edit('number',e.target.value)} placeholder="예: 02-0000-0000" required/></label>
      {draft.numberHint&&<p role="status">{draft.numberHint}</p>}
      {draft.number.trim()&&!validatePhoneDraft({...draft,name:'확인',purpose:'확인'})&&<p role="status">일반 전화번호 하나를 입력하세요.</p>}
      <label>통화 목적<textarea value={draft.purpose} maxLength={400} rows={2} onChange={e=>edit('purpose',e.target.value)} placeholder="예: 토요일 저녁 7시에 두 자리 가능한지 확인" required/></label>
      {plan&&<p className="az-delegated-phone__recipient"><b>{plan.name}</b> · <bdi>{plan.number}</bdi></p>}
      {voiceBusy&&<p role="status">현재 아젠투지 대화를 종료한 뒤 모의 통화를 시작할 수 있습니다.</p>}
      <button className="az-delegated-phone__primary" type="submit" disabled={!plan||voiceBusy}>모의 전화 걸기</button>
    </form>:<><div className="az-delegated-phone__body">
      <p className="az-delegated-phone__recipient"><b>{state.plan?.name}</b> · <bdi>{state.plan?.number}</bdi><br/>{state.plan?.purpose}</p>
      <p role={state.phase==='failed'||state.phase==='unknown'||state.phase==='handoff-unconfirmed'?'alert':'status'}>{state.notice}</p>
      {!!state.captions.length&&<ol ref={transcript} aria-label="실시간 통화 자막" className="az-delegated-phone__captions" tabIndex={0}
        onScroll={e=>{const node=e.currentTarget;follow.current=node.scrollHeight-node.scrollTop-node.clientHeight<8;}}>
        {state.captions.map((line,i)=><li key={i}><b>{line.speaker==='peer'?'상대방':'아젠투지'}{line.final?'':' · 필사 중'}</b>{line.text}</li>)}
      </ol>}
      {state.phase==='ai'&&<form onSubmit={e=>{e.preventDefault();if(call.steer(note))setNote('');}}>
        <label>AI에만 전달할 추가 지시<input value={note} maxLength={240} onChange={e=>setNote(e.target.value)} placeholder="예: 창가 자리도 물어봐"/></label>
        <button type="submit" disabled={!note.trim()}>추가 지시 보내기</button>
        {state.steering&&<p role="status">추가 지시 전달: {state.steering}</p>}
      </form>}
      {state.outcome&&<p><b>통화 결과</b> · {state.outcome}</p>}
    </div>
      {!terminal.has(state.phase)&&<footer className="az-delegated-phone__actions">
        {['starting-ai','ai'].includes(state.phase)&&<button type="button" className="az-delegated-phone__primary" onClick={()=>void call.takeover()}>내가 이어받기</button>}
        <button type="button" disabled={state.phase==='ending'} onClick={()=>void call.end()}>통화 종료</button>
      </footer>}
    </>}
  </section>;
}
