import React,{useCallback,useEffect,useRef,useState} from 'react';
import {AiTerminalServerResponseError} from '../aiTerminalClient';
import {useDeviceNotifyCallEnded} from '../useDeviceNotifyCallEnded';
import {KAT_CLOUD_KEY_MAX_LENGTH,KAT_STATUS_POLL_LIMIT_MS,claimKatUnknownDialHere,forgetKatDialedHere,katCallPhase,katStatusPollDelay,katWasDialedHere,markKatDialedHere,setKatUnknownDialHere,katCallStatusLabel,type KatCloudConnection,type KatCloudGroup,type KatDialForm,type KatDialReceipt,type KatDialField} from '../delegatedPhonePilotProtocol';

function groupStatus(group: KatCloudGroup): string {
  switch (group.state) {
    case 'listed': return group.agents ? `발신 상담원 ${group.agents}명 · 활성 ${group.active}명` : '등록된 발신 상담원 없음';
    case 'plan-required': return '비즈니스 요금제 또는 그룹 별도 허용 필요';
    case 'ai-disabled': return '그룹에서 AI 상담원 기능을 켜야 합니다';
    case 'unavailable': return '발신 상담원 조회 실패';
  }
}

export function DockDelegatedPhoneKat({request}: {
  request(body: Record<string, unknown>): Promise<any>;
}) {
  const [connection,setConnection] = useState<KatCloudConnection>();
  const [key,setKey] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const pending = useRef(false);

  const perform = useCallback(async (action: 'status' | 'save' | 'check' | 'remove', apiKey?:string) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    if (action !== 'status') setConnection(previous => previous && {configured:previous.configured});
    try {
      const result = await request(action === 'save' ? {action:'kat.save',apiKey} : {action:`kat.${action}`});
      setConnection(result);
      if (action === 'save' || action === 'remove') setKey('');
    } catch (failure) {
      setError(failure instanceof AiTerminalServerResponseError ? failure.message : 'KAT Cloud 설정 결과를 확인하지 못했습니다. 다시 확인하세요.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, [request]);

  useEffect(() => { void perform('status'); }, [perform]);

  return <div className="az-delegated-phone__kat">
    <p>KAT Cloud 상담원이 전화하고 대화합니다. API 키를 인증한 뒤 Mac 키체인에 저장합니다.</p>
    <form onSubmit={event => { event.preventDefault(); if (key.trim()) void perform('save',key); }}>
      <label>KAT Cloud API 키
        <input type="password" autoComplete="new-password" spellCheck={false} autoCapitalize="none"
          value={key} maxLength={KAT_CLOUD_KEY_MAX_LENGTH} disabled={busy} onChange={event => setKey(event.target.value)} required/>
      </label>
      <div className="az-delegated-phone__connection-buttons">
        <button type="submit" className="az-delegated-phone__primary" disabled={busy || !key.trim()}>키 저장 및 인증 확인</button>
        {connection?.configured && <>
          <button type="button" disabled={busy} onClick={() => void perform('check')}>저장된 키 확인</button>
          <button type="button" disabled={busy} onClick={() => void perform('remove')}>저장된 키 삭제</button>
        </>}
      </div>
    </form>
    {error && <p role="alert">{error}</p>}
    <p role="status">{busy ? 'KAT Cloud 확인 중…' : connection?.groups
      ? 'API 키 인증 완료'
      : connection?.configured ? 'API 키 저장됨' : connection && '저장된 API 키 없음'}</p>
    {connection?.groups && (connection.groups.length ? <ul aria-label="KAT Cloud 발신 상담원 조회 결과">
      {connection.groups.map(group => <li key={group.id}>그룹 {group.id} · {groupStatus(group)}</li>)}
      {!!connection.remainingGroups && <li>미확인 그룹 {connection.remainingGroups}개</li>}
    </ul> : <p>이 API 키에 연결된 그룹이 없습니다.</p>)}
    {connection?.configured&&<KatOutbound request={request}/>}
  </div>;
}

function parseField(field:KatDialField,value:string):unknown {
  if (field.type==='string')return value;
  const parsed:unknown=JSON.parse(value);
  if ((field.type==='integer'&&!Number.isSafeInteger(parsed))||
      (field.type==='number'&&(typeof parsed!=='number'||!Number.isFinite(parsed)))||
      (field.type==='boolean'&&typeof parsed!=='boolean')||
      (field.type==='array'&&!Array.isArray(parsed))||
      (field.type==='object'&&(!parsed||typeof parsed!=='object'||Array.isArray(parsed)))) throw Error();
  return parsed;
}

function KatOutbound({request}:{request(body:Record<string,unknown>):Promise<any>}) {
  const [form,setForm]=useState<KatDialForm>();
  const [inputs,setInputs]=useState<Record<string,string>>({});
  const [review,setReview]=useState<Record<string,unknown>>();
  const [receipt,setReceipt]=useState<KatDialReceipt>();
  const [status,setStatus]=useState<string|null>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [dialing,setDialing]=useState(false);
  const [tracking,setTracking]=useState<'on'|'slow'|'done'|'stopped'>();
  // This page placed the accepted request: the call counts as live before KAT's first status (「통화가 끝났을 때」).
  // Kept outside the component (markKatDialedHere), so switching the connection tab and back does not lose it.
  const dialedHere=katWasDialedHere(receipt?.requestId);
  useDeviceNotifyCallEnded(receipt?.phase==='accepted'?katCallPhase(status??null,dialedHere):undefined,'kat');
  // After the end was seen (and said, by the effect above), a later remount is a first look at an ended call, not news.
  useEffect(()=>{if (receipt?.requestId&&status&&katCallStatusLabel(status).terminal)forgetKatDialedHere(receipt.requestId);},[receipt?.requestId,status]);
  // Requests run one after another: a manual click waits behind an automatic status check instead of failing.
  const lock=useRef<Promise<unknown>>(Promise.resolve());
  const active=useRef(0);
  const dialPending=useRef(false);
  const statusRef=useRef<string|null>(null);
  const run=useCallback((body:Record<string,unknown>,install:(value:any)=>void,quiet=false):Promise<boolean>=>{
    active.current++;
    const next=lock.current.then(async()=>{
      if (!quiet) {setBusy(true);setError('');}
      try {install(await request(body));return true;}
      catch(e) {
        if (!quiet) setError(e instanceof AiTerminalServerResponseError?e.message:'KAT Cloud 요청 결과를 확인하지 못했습니다.');
        return false;
      } finally {active.current--;if (!quiet) setBusy(false);}
    });
    lock.current=next;
    return next;
  },[request]);
  const installStatus=useCallback((value:{status:string|null})=>{statusRef.current=value.status;setStatus(value.status);},[]);
  useEffect(()=>{void run({action:'kat.call-receipt'},value=>setReceipt(value.receipt??undefined));},[run]);
  // After KAT accepts the request, follow its status on a backoff, then once a minute past 10 minutes, until a terminal value
  // or the slow limit (katStatusPollDelay). No redial.
  useEffect(()=>{
    if (receipt?.phase!=='accepted'||!receipt.requestId)return;
    let stopped=false,step=0,timer:ReturnType<typeof setTimeout>|undefined;
    const started=Date.now();
    const finished=()=>!!statusRef.current&&katCallStatusLabel(statusRef.current).terminal;
    const schedule=()=>{
      const elapsed=Date.now()-started;
      const delay=katStatusPollDelay(step++,elapsed);
      if (delay===undefined) {setTracking('stopped');return;}
      if (elapsed>=KAT_STATUS_POLL_LIMIT_MS)setTracking('slow');
      timer=setTimeout(()=>void tick(),delay);
    };
    const tick=async()=>{
      if (stopped)return;
      if (finished()) {setTracking('done');return;}
      // Skip a beat rather than queue behind a person's own request.
      if (active.current===0) await run({action:'kat.call-status'},value=>{if (!stopped)installStatus(value);},true);
      if (stopped)return;
      if (finished()) {setTracking('done');return;}
      schedule();
    };
    setTracking(finished()?'done':'on');
    if (!finished())schedule();
    return ()=>{stopped=true;clearTimeout(timer);};
  },[receipt?.phase,receipt?.requestId,run,installStatus]);
  const fetchForm=()=>void run({action:'kat.dial-form'},(value:KatDialForm)=>{
    setForm(value);
    setInputs(value.groups.length===1&&value.fields.some(field=>field.group)?{groupId:String(value.groups[0])}:{});
    setReview(undefined);
  });
  const reviewInputs=()=>{
    if (!form)return;
    const entries:Array<[string,unknown]>=[];
    for (const field of form.fields) {
      const value=inputs[field.name]?.trim();
      if (!value) {
        if (!field.required)continue;
        setError(field.title+' 항목을 입력하세요.');return;
      }
      try {entries.push([field.name,parseField(field,value)]);}
      catch {setError(field.title+' 항목의 입력 형식을 확인하세요.');return;}
    }
    setError('');setReview(Object.fromEntries(entries));
  };
  const dial=()=>{
    if (!form||!review||dialPending.current)return;
    dialPending.current=true;
    const values=review;
    setReview(undefined);setForm(undefined);installStatus({status:null});setTracking(undefined);
    setReceipt(undefined);setKatUnknownDialHere(false);setDialing(true);
    // While the request is in flight the outcome is not known yet: say so, not "could not confirm".
    let answered=false;
    void run({action:'kat.dial',token:form.token,values},value=>{
      answered=true;
      if (value?.phase==='accepted'&&value.requestId)markKatDialedHere(value.requestId);
      setKatUnknownDialHere(value?.phase==='unknown');
      setReceipt(value);
    }).finally(()=>{
      if (!answered) {setKatUnknownDialHere(true);setReceipt({phase:'unknown'});}
      setDialing(false);dialPending.current=false;
    });
  };
  const edit=(name:string,value:string)=>setInputs(previous=>({...previous,[name]:value}));
  const selectedGroup=Number(inputs.groupId)||form?.groups[0];
  const agents=form?.agents.filter(agent=>agent.groupId===selectedGroup)??[];
  return <div className="az-delegated-phone__kat-outbound">
    {dialing&&<p role="status">접수 중… KAT Cloud의 답을 기다리고 있습니다.</p>}
    {receipt?.phase==='accepted'&&<>
      <p role="status">발신 요청 접수 · {receipt.requestId}{status&&' · '+katCallStatusLabel(status).label}</p>
      {tracking==='on'&&<p className="az-delegated-phone__hint">통화 상태를 자동으로 확인하고 있습니다.</p>}
      {tracking==='slow'&&<p className="az-delegated-phone__hint">10분이 지나 1분마다 통화 상태를 확인하고 있습니다.</p>}
      {tracking==='stopped'&&<p className="az-delegated-phone__hint">2시간이 지나 자동 확인을 멈췄습니다. 필요하면 직접 확인하세요.</p>}
      <button type="button" disabled={busy} onClick={()=>void run({action:'kat.call-status'},installStatus)}>KAT 통화 상태 확인</button>
    </>}
    {receipt?.phase==='rejected'&&<p role="status">KAT Cloud가 발신 요청을 거절했습니다. 키에 연결된 그룹과 AI 발신 권한을 확인하세요.</p>}
    {receipt?.phase==='unknown'&&!dialing&&<p role="alert">발신 접수 결과를 확인할 수 없습니다. 다시 걸지 말고 KAT Cloud에서 통화 기록을 확인하세요.</p>}
    {receipt?.phase==='unknown'&&!busy&&!dialing&&<div className="az-delegated-phone__connection-buttons">
      <button type="button" onClick={()=>void run({action:'kat.call-receipt'},value=>{claimKatUnknownDialHere(value.receipt??undefined);setReceipt(value.receipt??undefined);})}>접수 결과 다시 확인</button>
      <button type="button" onClick={()=>void run({action:'kat.clear-unknown'},()=>{setKatUnknownDialHere(false);setReceipt(undefined);})}>KAT Cloud에서 기록 확인 완료</button>
    </div>}
    {!form&&!dialing&&receipt?.phase!=='unknown'&&<button type="button" disabled={busy} onClick={fetchForm}>KAT 발신 양식 불러오기</button>}
    {form&&<form onSubmit={event=>{event.preventDefault();reviewInputs();}}>
      {form.fields.map(field=><label key={field.name}>{field.title}
        {field.description&&<small>{field.description}</small>}
        {field.group?<select value={inputs[field.name]??''} disabled={busy||!!review} required={field.required}
          onChange={event=>setInputs(previous=>({...previous,groupId:event.target.value,agentId:''}))}>
          <option value="">그룹 선택</option>
          {form.groups.map(id=><option key={id} value={id}>그룹 {id}</option>)}
        </select>:field.name==='agentId'&&agents.length>0?<select value={inputs[field.name]??''} disabled={busy||!!review}
          required={field.required} onChange={event=>edit(field.name,event.target.value)}>
          <option value="">발신 상담원 선택</option>
          {agents.map(agent=><option key={agent.id} value={agent.id}>{agent.name}</option>)}
        </select>:<input value={inputs[field.name]??''} disabled={busy||!!review} maxLength={4000} required={field.required}
          placeholder={field.type==='string'?undefined:field.type==='boolean'?'true / false':field.type==='integer'||field.type==='number'?'숫자':'JSON'}
          onChange={event=>edit(field.name,event.target.value)}/>}
      </label>)}
      {review?<div>
        <p>위 내용으로 KAT Cloud에 발신을 요청합니다.</p>
        <p className="az-delegated-phone__hint">이 경로에서는 선택한 KAT 상담원이 직접 통화합니다. AI라는 소개와 동의 안내도 그 상담원 설정대로 나가며, 아젠투지의 소개 문구와 동의 확인은 쓰이지 않습니다. KAT Cloud에서 상담원이 AI임을 밝히도록 설정됐는지 확인하세요.</p>
        <button type="button" disabled={busy} className="az-delegated-phone__primary" onClick={dial}>확인하고 KAT 전화 걸기</button>{' '}
        <button type="button" disabled={busy} onClick={()=>setReview(undefined)}>수정</button>
      </div>:<button type="submit" disabled={busy}>KAT 발신 내용 확인</button>}
    </form>}
    {error&&<p role="alert">{error}</p>}
  </div>;
}
