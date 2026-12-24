import React,{useEffect,useRef,useState} from 'react';
import {communityControlRequest} from './agentDialogueControlClient';
import {normalizeOpsReceipt,opsRequestId,opsRequestText,OPS_REQUEST_MAX_TEXT_BYTES,OPS_STATE_LABELS,type OpsRequestReceipt} from './opsRequestProtocol';
import {openWorkroomPopout} from './workroomPopoutClient';
import {workroomPopoutTitle} from './workroomPopout';
import {isDeployedWeb,isTauri} from './lib/env';
import './OpsRequestPanel.css';

const LAST_REQUEST='agentstoz:ops-request:v1';
function previous(endpointId:string):string|null{try{const r=JSON.parse(localStorage.getItem(LAST_REQUEST)??'null');return r?.endpointId===endpointId?opsRequestId(r.requestId):null;}catch{return null;}}
export async function callOpsFromApp(request:Record<string,unknown>){return communityControlRequest({operation:'ops-action',request});}
/** Main-window receiver: runs even while hidden, because remote calls must bring the receiving OPS forward. */
export function OpsRequestWindows({onError,onOpenInline}:{onError:(error:string)=>void;onOpenInline?:(receipt:OpsRequestReceipt)=>void|Promise<void>}){
  const errorRef=useRef(onError);errorRef.current=onError;
  const inlineRef=useRef(onOpenInline);inlineRef.current=onOpenInline;
  useEffect(()=>{
    if(isDeployedWeb())return;let stopped=false,timer:ReturnType<typeof setTimeout>;
    const opened=new Map<string,boolean>();
    const poll=async()=>{
      let opening=false;
      try{
        const value=await communityControlRequest({operation:'ops-windows'});
        for(const item of value.windows??[]){
          if(stopped)return;
          const r=normalizeOpsReceipt(item.receipt);
          if(!r.sessionId||!r.targetId||!r.agent)continue;
          // On the web a background popup can be blocked. Its failure remains visible and unacknowledged.
          if(!opened.has(r.sessionId)){
            opening=true;
            let inline=false;
            try{await openWorkroomPopout({sessionId:r.sessionId,targetId:r.targetId,agent:r.agent,bypassPermissions:false},workroomPopoutTitle('AgentsToZ OPS',r.agent));}
            catch(e){if(!inlineRef.current)throw e;await inlineRef.current(r);inline=true;errorRef.current('아젠투지(OPS) 새 창을 열 수 없어 이 기기의 본창 워크룸에서 엽니다.');}
            opened.set(r.sessionId,inline);if(opened.size>64)opened.delete(opened.keys().next().value!);
          }
          await communityControlRequest({operation:'ops-window-opened',claimId:item.claimId,...(opened.get(r.sessionId)?{inline:true}:{})});
        }
      }catch(e){if(!stopped&&opening)errorRef.current(`상대 기기에서 받은 아젠투지(OPS) 창을 확인하세요. ${String(e)}`);}
      if(!stopped)timer=setTimeout(poll,3000);
    };
    void poll();return()=>{stopped=true;clearTimeout(timer);};
  },[]);
  return null;
}

/** Refusals that happen on this Mac before anything is sent: the request certainly never reached the receiver. */
const NOT_SENT_CODES=new Set(['OPS_REQUEST_PERMISSION','OPS_REQUEST_TARGET','AGENT_DIALOGUE_CONTROL_NOT_IN_COMMUNITY','AGENT_DIALOGUE_CONTROL_TARGET_INVALID']);
/**
 * Answers that the receiver holds no task for this ID. The receiver takes control requests in order and admits one
 * request at a time, so a status read sent after a submit attempt sees that admission if it happened. Not-found is
 * still only what its ledger knows under its current OPS binding (a moved OPS folder or lost app data forgets a task
 * that may be running), so the message says what is known and asks to check before sending a new task.
 */
const NOT_ADMITTED_CODES=new Set(['OPS_REQUEST_NOT_FOUND','OPS_HOST_OUTDATED']);
const NOT_FOUND_TEXT='상대 기기에서 이 요청을 찾지 못했습니다. 이미 실행 중이었는지 상대 워크룸에서 확인한 뒤 새 작업으로 보내세요.';
/**
 * A submit failure whose text is the receiver's own definite answer, worth repeating as the reason once not-found
 * follows. Timeouts and unknown outcomes are not reasons: quoted before not-found they contradict it.
 */
const RECEIVER_ANSWER_CODES=new Set(['OPS_REQUEST_FAILED']);
const errorCode=(e:unknown)=>typeof (e as {code?:unknown})?.code==='string'?(e as {code:string}).code:'';
/** A current Mac says whether the request reached the receiver; an older one sends no outcome and the code sets decide. */
const errorOutcome=(e:unknown)=>typeof (e as {outcome?:unknown})?.outcome==='string'?(e as {outcome:string}).outcome:'';
const notSent=(e:unknown)=>errorOutcome(e)==='not-sent'||!errorOutcome(e)&&NOT_SENT_CODES.has(errorCode(e));
const errorText=(e:unknown)=>e instanceof Error?e.message:String(e);
const byteLength=(value:string)=>new TextEncoder().encode(value).length;

export function OpsRequestPanel({endpointId,deviceName,onClose,onViewWorkroom}:{endpointId:string;deviceName:string;onClose:()=>void;onViewWorkroom:()=>void}){
  const [text,setText]=useState(''),[requestId,setRequestId]=useState<string|null>(()=>previous(endpointId));
  const [receipt,setReceipt]=useState<OpsRequestReceipt|null>(null),[error,setError]=useState(''),[sending,setSending]=useState(false);
  // Set only by a definitive answer for the current ID; then a new task (a new ID) cannot run the same work twice.
  const [notAdmitted,setNotAdmitted]=useState(false),[pollKey,setPollKey]=useState(0);
  const currentRequest=useRef(requestId);currentRequest.current=requestId;
  const sendingRef=useRef(false),submitSeq=useRef(0);
  // The receiver's reason for the last refused submit, kept when a later read proves the ID was never admitted.
  const refusal=useRef('');
  // A restored ID may have been sent by an earlier screen; only a fresh ID starts out certainly unsent.
  const maybeSent=useRef(requestId!==null);
  const alive=useRef(true);useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const forget=()=>{refusal.current='';currentRequest.current=null;setRequestId(null);setReceipt(null);setNotAdmitted(false);maybeSent.current=false;try{localStorage.removeItem(LAST_REQUEST);}catch{}};
  const read=async(id:string)=>{
    // A read that started while a submit was in flight cannot prove anything about that submit.
    const seq=submitSeq.current,idle=!sendingRef.current;
    try{
      const value=await callOpsFromApp({operation:'status',endpointId,requestId:id});
      const receipt=normalizeOpsReceipt(value.receipt);if(alive.current&&currentRequest.current===id){setReceipt(receipt);setNotAdmitted(false);setError('');}return receipt;
    }catch(e){
      if(NOT_ADMITTED_CODES.has(errorCode(e))&&idle&&seq===submitSeq.current&&alive.current&&currentRequest.current===id){
        setNotAdmitted(true);
        setError(errorCode(e)==='OPS_HOST_OUTDATED'?errorText(e):`${refusal.current?refusal.current+' ':''}${NOT_FOUND_TEXT}`);
      }
      throw e;
    }
  };
  useEffect(()=>{
    if(!requestId)return;let stopped=false,timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      if(!sendingRef.current){
        try{const r=await read(requestId);if(['completed','failed','unknown'].includes(r.state))return;}
        catch(e){
          if(NOT_ADMITTED_CODES.has(errorCode(e))&&!sendingRef.current)return;
          if(!stopped&&alive.current&&!sendingRef.current)setError(`${errorText(e)} 요청 ID를 유지합니다. 연결 후 같은 작업의 상태를 다시 확인합니다.`);
        }
      }
      if(!stopped)timer=setTimeout(poll,5000);
    };void poll();return()=>{stopped=true;clearTimeout(timer);};
  },[endpointId,requestId,pollKey]);
  const bytes=byteLength(text),tooLong=bytes>OPS_REQUEST_MAX_TEXT_BYTES;
  const send=async()=>{
    if(tooLong){setError(`작업 내용이 너무 깁니다 (${bytes.toLocaleString()} / ${OPS_REQUEST_MAX_TEXT_BYTES.toLocaleString()}바이트). 줄여서 보내세요.`);return;}
    let task:string;try{task=opsRequestText(text);}catch(e){setError(errorText(e));return;}
    const id=requestId??crypto.randomUUID();if(!requestId)maybeSent.current=false;
    sendingRef.current=true;submitSeq.current++;refusal.current='';setSending(true);setError('');setNotAdmitted(false);
    // Only IDs persist in the browser. The request and result are encrypted in the receiving app's ledger.
    try{localStorage.setItem(LAST_REQUEST,JSON.stringify({endpointId,requestId:id}));}catch{/* The visible request ID still permits status lookup. */}
    currentRequest.current=id;setRequestId(id);
    try{const value=await callOpsFromApp({operation:'submit',endpointId,requestId:id,text:task});maybeSent.current=true;if(alive.current&&currentRequest.current===id)setReceipt(normalizeOpsReceipt(value.receipt));}
    catch(e){
      if(alive.current&&currentRequest.current===id){
        if(notSent(e)&&!maybeSent.current){forget();setError(`${errorText(e)} 요청은 보내지 않았습니다.`);}
        // An AgentsToZ without OPS requests certainly admitted nothing: the answer is to update it, not to wait.
        else if(errorCode(e)==='OPS_HOST_OUTDATED'){maybeSent.current=true;setNotAdmitted(true);setError(errorText(e));}
        else{
          maybeSent.current=true;refusal.current=RECEIVER_ANSWER_CODES.has(errorCode(e))?errorText(e):'';
          setError(`${errorText(e)} 접수 여부가 미확정입니다. 새 요청을 만들지 않고 같은 ID로 확인합니다.`);
        }
      }
    }
    finally{sendingRef.current=false;if(alive.current){setSending(false);setPollKey(k=>k+1);}}
  };
  const terminal=receipt&&['completed','failed','unknown'].includes(receipt.state);
  return <dialog className="ops-request-modal" aria-labelledby="ops-request-title" ref={node=>{if(node&&!node.open)node.showModal();}} onCancel={e=>{e.preventDefault();onClose();}}>
    <section className="w-full max-w-xl max-h-[90vh] overflow-auto rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5" data-testid="ops-request-panel">
      <h2 id="ops-request-title" className="text-lg font-semibold">{deviceName} · 아젠투지(OPS)에 작업 맡기기</h2>
      <p className="my-3 text-sm">상대 기기에 설정된 AI로 아젠투지(OPS) 워크룸을 열어 처리하고, 결과를 이곳으로 돌려받습니다.</p>
      {!requestId&&<label className="block">맡길 작업<textarea aria-label="맡길 작업" className="my-2 min-h-28 w-full rounded-lg border border-[var(--line)] bg-transparent p-3" value={text} onChange={e=>setText(e.target.value)}/></label>}
      {/* Bytes, not characters: one Korean character is three bytes, so maxLength would let 3x the limit through. */}
      {!requestId&&bytes>OPS_REQUEST_MAX_TEXT_BYTES*0.8&&<p className="text-xs" data-testid="ops-request-bytes" data-over={tooLong?'true':'false'}>{bytes.toLocaleString()} / {OPS_REQUEST_MAX_TEXT_BYTES.toLocaleString()}바이트{tooLong?' · 너무 깁니다':''}</p>}
      {requestId&&<p className="break-all text-xs">요청 ID: {requestId}</p>}
      {requestId&&text&&<p className="my-3 whitespace-pre-wrap text-sm">맡긴 작업: {text}</p>}
      {receipt&&<div aria-live="polite" className="my-3" data-testid="ops-request-result">
        <p className="font-semibold">{OPS_STATE_LABELS[receipt.state]}{receipt.agent?` · ${receipt.agent}`:''}</p>
        {receipt.sessionId&&<p className="text-sm">상대 아젠투지(OPS) 창: {receipt.windowOpened?'새 창 열림 확인':receipt.windowFallback?'본창 워크룸에서 열림':'열기 대기'}</p>}
        {receipt.message&&<p>{receipt.message}</p>}
        {receipt.result&&<p className="whitespace-pre-wrap">{receipt.result}</p>}
        {receipt.evidence&&<p className="mt-3 whitespace-pre-wrap text-sm">수행 근거: {receipt.evidence}</p>}
        {receipt.state==='needs-attention'&&<p>상대 기기의 아젠투지(OPS)에서 로그인·신뢰·승인 화면을 확인해 주세요.</p>}
      </div>}
      {error&&<p role="alert" className="my-3 text-sm">{error}</p>}
      <div className="mt-4 flex flex-wrap gap-3">
        {!requestId&&<button type="button" disabled={sending||!text.trim()||tooLong} onClick={()=>void send()}>상대 OPS 열고 작업 맡기기</button>}
        {requestId&&<button type="button" disabled={sending} onClick={()=>void read(requestId).catch(e=>{if(!NOT_ADMITTED_CODES.has(errorCode(e)))setError(errorText(e));})}>같은 요청 상태 확인</button>}
        {requestId&&!receipt&&text&&<button type="button" disabled={sending} onClick={()=>void send()}>같은 요청 다시 접수</button>}
        {(terminal||notAdmitted)&&<button type="button" disabled={sending} onClick={()=>{forget();if(terminal)setText('');setError('');}}>새 작업 작성</button>}
        <button type="button" onClick={onViewWorkroom}>상대 워크룸 보기</button>
        <button type="button" onClick={onClose}>닫기</button>
      </div>
    </section>
  </dialog>;
}

const LAST_FANOUT='agentstoz:ops-fanout:v1';
/** Byte budget of the question: the fixed header the receivers see is counted too (src/opsRequestFanout.ts). */
const FANOUT_HEADER_BYTES=byteLength('[모든 OPS에 묻는 질문 · 읽기 전용으로 답해 주세요]\n'),FANOUT_MAX_BYTES=OPS_REQUEST_MAX_TEXT_BYTES-FANOUT_HEADER_BYTES;
interface FanoutRow {endpointId:string;displayName:string;requestId:string;receipt?:OpsRequestReceipt;error?:{code:string;error:string;outcome:string}}
interface FanoutSkip {endpointId:string;displayName:string;reason:string;message:string}
interface FanoutSaved {fanoutId:string;endpointIds:string[]}
function savedFanout():FanoutSaved|null{
  try{const r=JSON.parse(localStorage.getItem(LAST_FANOUT)??'null');if(!r||!Array.isArray(r.endpointIds))return null;
    return {fanoutId:opsRequestId(r.fanoutId),endpointIds:r.endpointIds.slice(0,8).map(opsRequestId)};}catch{return null;}
}
const PENDING_STATES=['queued','starting','running','needs-attention'];
function fanoutRows(value:Record<string,unknown>):FanoutRow[]{
  return (Array.isArray(value.devices)?value.devices:[]).flatMap((item:any)=>{
    try{return [{endpointId:opsRequestId(item.endpointId),displayName:String(item.displayName||'상대 기기'),requestId:opsRequestId(item.requestId),
      ...(item.receipt?{receipt:normalizeOpsReceipt(item.receipt)}:{}),
      ...(item.error?{error:{code:String(item.error.code??''),error:String(item.error.error??''),outcome:String(item.error.outcome??'')}}:{})}];}
    catch{return [];}
  });
}

/**
 * 「모든 OPS에 묻기」: one question to every current community OPS. Each device answers from its own memory and git and
 * its answer stays its own row; nothing is merged or saved as this Mac's memory. The receiving IDs are derived from one
 * fanoutId, so 「같은 질문 다시 보내기」 can never create a second task on any device. Only IDs persist in the browser.
 */
export function OpsAskAllPanel({devices,onClose}:{devices:readonly {key:string;name:string}[];onClose:()=>void}){
  // A stored fan-out with no device list was being sent when this screen last closed: it may have reached some devices.
  const [restored]=useState(()=>savedFanout());
  const [question,setQuestion]=useState(''),[saved,setSaved]=useState<FanoutSaved|null>(()=>restored?.endpointIds.length?restored:null);
  const [rows,setRows]=useState<FanoutRow[]>([]),[skipped,setSkipped]=useState<FanoutSkip[]>([]);
  const [error,setError]=useState(''),[sending,setSending]=useState(false),[pollKey,setPollKey]=useState(0);
  // A fan-out that failed as a whole with an unknown outcome keeps its fanoutId: re-sending it is safe by construction.
  const [unsure,setUnsure]=useState<string|null>(()=>restored&&!restored.endpointIds.length?restored.fanoutId:null);
  const alive=useRef(true);useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const current=useRef(saved?.fanoutId??null);current.current=saved?.fanoutId??unsure;
  const nameOf=(endpointId:string)=>devices.find(d=>d.key===endpointId)?.name??'상대 기기';
  const merge=(next:FanoutRow[])=>setRows(prior=>{
    const byId=new Map(prior.map(row=>[row.endpointId,row]));
    for(const row of next)byId.set(row.endpointId,{...row,displayName:row.displayName||byId.get(row.endpointId)?.displayName||nameOf(row.endpointId)});
    return [...byId.values()];
  });
  const read=async(target:FanoutSaved,only?:string)=>{
    const value=await callOpsFromApp({operation:'ask-wait',fanoutId:target.fanoutId,endpointIds:only?[only]:target.endpointIds,timeoutMs:0});
    if(alive.current&&current.current===target.fanoutId){merge(fanoutRows(value));setError('');}
    return value;
  };
  useEffect(()=>{
    if(!saved)return;let stopped=false,timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      try{const value=await read(saved);if(value.waitAgain!==true)return;}
      catch(e){if(!stopped&&alive.current)setError(`${errorText(e)} 같은 질문의 기기별 상태를 다시 확인합니다.`);}
      if(!stopped)timer=setTimeout(poll,5000);
    };void poll();return()=>{stopped=true;clearTimeout(timer);};
  },[saved?.fanoutId,pollKey]);
  const bytes=byteLength(question),tooLong=bytes>FANOUT_MAX_BYTES;
  const send=async()=>{
    if(tooLong){setError(`질문이 너무 깁니다 (${bytes.toLocaleString()} / ${FANOUT_MAX_BYTES.toLocaleString()}바이트).`);return;}
    let text:string;try{text=opsRequestText(question,FANOUT_MAX_BYTES);}catch(e){setError(errorText(e));return;}
    const fanoutId=unsure??crypto.randomUUID();current.current=fanoutId;
    // Written before sending, like the single composer's request ID: a closed screen can still resend under the same ID.
    try{localStorage.setItem(LAST_FANOUT,JSON.stringify({fanoutId,endpointIds:[]}));}catch{}
    setSending(true);setError('');
    try{
      const value=await callOpsFromApp({operation:'ask',fanoutId,question:text});
      if(!alive.current)return;
      const next=fanoutRows(value),endpointIds=next.map(row=>row.endpointId);
      setSkipped((Array.isArray(value.skipped)?value.skipped:[]).map((s:any)=>({endpointId:String(s.endpointId),displayName:String(s.displayName||'상대 기기'),reason:String(s.reason),message:String(s.message)})));
      setRows(next);setUnsure(null);
      if(endpointIds.length){
        const target={fanoutId,endpointIds};
        try{localStorage.setItem(LAST_FANOUT,JSON.stringify(target));}catch{/* The rows on screen still allow a status check. */}
        setSaved(target);setPollKey(k=>k+1);
      }else{try{localStorage.removeItem(LAST_FANOUT);}catch{}setError(typeof value.message==='string'?value.message:'물을 수 있는 OPS 기기가 없습니다.');}
    }catch(e){
      if(!alive.current)return;
      if(notSent(e)&&!unsure){try{localStorage.removeItem(LAST_FANOUT);}catch{}setUnsure(null);setError(`${errorText(e)} 질문은 보내지 않았습니다.`);}
      else{setUnsure(fanoutId);setError(`${errorText(e)} 어느 기기에 접수됐는지 확인하지 못했습니다. 「같은 질문 다시 보내기」는 기기마다 같은 요청 ID를 쓰므로 두 번 실행되지 않습니다.`);}
    }finally{if(alive.current)setSending(false);}
  };
  const forget=()=>{try{localStorage.removeItem(LAST_FANOUT);}catch{}current.current=null;setSaved(null);setRows([]);setSkipped([]);setUnsure(null);setQuestion('');setError('');};
  const settled=saved!==null&&rows.length>0&&rows.every(row=>row.error||row.receipt&&!PENDING_STATES.includes(row.receipt.state));
  const composing=!saved;
  return <dialog className="ops-request-modal" aria-labelledby="ops-ask-all-title" ref={node=>{if(node&&!node.open)node.showModal();}} onCancel={e=>{e.preventDefault();onClose();}}>
    <section className="w-full max-w-xl max-h-[90vh] overflow-auto rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5" data-testid="ops-ask-all-panel">
      <h2 id="ops-ask-all-title" className="text-lg font-semibold">모든 OPS에 묻기</h2>
      <p className="my-3 text-sm">커뮤니티의 다른 기기 OPS마다 같은 질문을 보냅니다. 각 기기는 자기 장기기억과 git 기록을 읽기 전용으로 확인해 답하고, 답은 기기별로 따로 보여 줍니다.</p>
      {composing&&<label className="block">질문<textarea aria-label="모든 OPS에 물을 질문" className="my-2 min-h-28 w-full rounded-lg border border-[var(--line)] bg-transparent p-3" value={question} onChange={e=>setQuestion(e.target.value)}/></label>}
      {composing&&bytes>FANOUT_MAX_BYTES*0.8&&<p className="text-xs" data-testid="ops-ask-all-bytes" data-over={tooLong?'true':'false'}>{bytes.toLocaleString()} / {FANOUT_MAX_BYTES.toLocaleString()}바이트{tooLong?' · 너무 깁니다':''}</p>}
      {saved&&question&&<p className="my-3 whitespace-pre-wrap text-sm">물은 질문: {question}</p>}
      {rows.length>0&&<ul aria-live="polite" className="my-3" data-testid="ops-ask-all-rows">{rows.map(row=><li key={row.endpointId} className="ops-ask-all__device" data-testid={'ops-ask-all-row-'+row.endpointId}>
        <p className="font-semibold">{row.displayName||nameOf(row.endpointId)} · {row.receipt?OPS_STATE_LABELS[row.receipt.state]:row.error?.outcome==='not-sent'?'보내지 않음':row.error?.outcome==='unknown'?'접수 미확정':'거절됨'}</p>
        {row.receipt?.message&&<p className="text-sm">{row.receipt.message}</p>}
        {row.receipt?.result&&<p className="whitespace-pre-wrap">{row.receipt.result}</p>}
        {row.receipt?.evidence&&<p className="mt-2 whitespace-pre-wrap text-sm">근거: {row.receipt.evidence}</p>}
        {row.receipt?.state==='needs-attention'&&<p className="text-sm">그 기기의 아젠투지(OPS)에서 로그인·신뢰·승인 화면을 확인해 주세요.</p>}
        {row.error&&<p role="alert" className="text-sm">{row.error.error}</p>}
        {saved&&<button type="button" disabled={sending} onClick={()=>void read(saved,row.endpointId).catch(e=>setError(errorText(e)))}>같은 요청 상태 확인</button>}
      </li>)}</ul>}
      {skipped.length>0&&<div className="my-3 text-sm" data-testid="ops-ask-all-skipped"><p className="font-semibold">보내지 않은 기기</p>
        <ul>{skipped.map(s=><li key={s.endpointId}>{s.displayName}: {s.message}</li>)}</ul></div>}
      {error&&<p role="alert" className="my-3 text-sm">{error}</p>}
      <div className="mt-4 flex flex-wrap gap-3">
        {composing&&!unsure&&<button type="button" disabled={sending||!question.trim()||tooLong} onClick={()=>void send()}>모든 OPS에 보내기</button>}
        {composing&&unsure&&<button type="button" disabled={sending||!question.trim()||tooLong} onClick={()=>void send()}>같은 질문 다시 보내기</button>}
        {(settled||unsure)&&<button type="button" disabled={sending} onClick={forget}>새 질문 작성</button>}
        <button type="button" onClick={onClose}>닫기</button>
      </div>
    </section>
  </dialog>;
}
