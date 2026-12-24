import React,{useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {terminalLocalRequest} from '../aiTerminalClient';
import {validatePhoneDraft,type PhoneDraft} from '../delegatedPhone';
import {PHONE_PILOT_ATTEMPT_MISSING,PHONE_PILOT_PATH,phonePilotLostState,phonePilotPollMs,phonePilotPolls,type PhonePilotState,type PhonePilotStatus,type PhoneVoice} from '../delegatedPhonePilotProtocol';
import {phoneLiveLine,phoneTranscriptCaptions} from '../delegatedPhoneLive';
import {phoneReadinessChecklist,type PhoneGeminiCheck} from '../delegatedPhoneReadiness';
import {DockDelegatedPhoneVoice} from './DockDelegatedPhoneVoice';
import {DockDelegatedPhoneKat} from './DockDelegatedPhoneKat';
import {DockDelegatedPhoneKakao} from './DockDelegatedPhoneKakao';
import './DockDelegatedPhone.css';

const terminal = new Set(['ended','failed','unknown']);
const request = (body:Record<string,unknown>) => terminalLocalRequest(PHONE_PILOT_PATH,body);
const message = (error:unknown) => error instanceof Error ? error.message : String(error);
const connections = [
  {id:'kat',label:'KAT Cloud'},
  {id:'usb',label:'USB 연결 전화'},
  {id:'kakao',label:'카카오 보이스톡'},
] as const;
type CallConnection = typeof connections[number]['id'];
import {BLACKHOLE_INSTALL} from '../delegatedPhoneReadiness';
import {useDeviceNotifyCallEnded} from '../useDeviceNotifyCallEnded';
/** Fixed-copy readiness notes, shown before anything is dialed or searched. `usb` adds the iPhone-only checks. */
export function phoneReadinessNotes(status: PhonePilotStatus, usb: boolean): string[] {
  const notes: string[] = [];
  if (status.helper === 'unresponsive') notes.push('전화 도우미가 응답하지 않았습니다. 아젠투지를 다시 연 뒤 연결 다시 확인을 누르세요.');
  else if (usb && (status.helper === 'unsupported-os' || !status.supported || !status.phone)) notes.push('이 Mac에서 전화 앱과 연결할 수 없습니다. macOS 26이 필요합니다.');
  if (usb && status.supported && !status.usb) notes.push('발신할 iPhone을 USB로 연결하세요. USB는 iPhone이 옆에 있는지 확인하는 데만 씁니다.');
  if (status.supported && !status.loopback) notes.push(status.loopbackOther?.length
    ? `BlackHole 2ch가 필요합니다. 이 Mac에는 ${status.loopbackOther.join(', ')}만 있어 통화에 쓸 수 없습니다. ${BLACKHOLE_INSTALL}`
    : `Mac에 BlackHole 2ch가 필요합니다. ${BLACKHOLE_INSTALL}`);
  if (status.defaultUsesLoopback) notes.push('기본 입력·출력에 BlackHole 2ch가 들어간 묶음(다중 출력·집합) 장치가 선택돼 있습니다. Mac 소리가 통화에 섞이지 않도록 시스템 설정 → 사운드에서 내장 스피커·마이크를 선택하세요.');
  if (status.koreanVoice === false) notes.push('Mac에 한국어 음성(Yuna)이 없어 AI 소개를 들려줄 수 없습니다. 시스템 설정 → 손쉬운 사용 → 읽기 및 말하기에서 한국어 음성을 추가하세요.');
  if (!status.gemini) notes.push('Mac 앱 설정에서 Gemini Live를 연결하세요.');
  if (!usb && status.kakaoAccessibility === false) notes.push('카카오톡을 조작할 손쉬운 사용 권한이 확인되지 않습니다. 시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용에서 아젠투지를 허용하세요.');
  if (status.busy && status.busyReason) notes.push(status.busyReason);
  return notes;
}
function usbReady(status: PhonePilotStatus) {
  return status.supported && status.phone && status.usb && status.loopback && !status.defaultUsesLoopback;
}

export function DockDelegatedPhonePilot({initial,close,voiceBusy}:{initial:PhoneDraft;close():void;voiceBusy:boolean}) {
  const [draft,setDraft]=useState(initial);
  const [status,setStatus]=useState<PhonePilotStatus>();
  const [state,setState]=useState<PhonePilotState>();
  const [callId,setCallId]=useState('');
  const [voice,setVoice]=useState<PhoneVoice>('default');
  const [confirm,setConfirm]=useState(false);
  const [settings,setSettings]=useState(false);
  const [note,setNote]=useState('');
  const [error,setError]=useState('');
  const [pollError,setPollError]=useState('');
  const [busy,setBusy]=useState(false);
  const [restored,setRestored]=useState('');
  const [connection,setConnection]=useState<CallConnection>('usb');
  const [geminiCheck,setGeminiCheck]=useState<PhoneGeminiCheck>();
  /** The host no longer holds this call (it restarted): the screen closes it locally and asks for no host action. */
  const [lost,setLost]=useState(false);
  const chosen=useRef(false);
  const body=useRef<HTMLDivElement>(null);
  const action=useRef(false), transcript=useRef<HTMLOListElement>(null), follow=useRef(true);
  const revision=useRef(0);
  const stateRef=useRef<PhonePilotState>(undefined);
  const install=useCallback((next:PhonePilotState)=>{
    stateRef.current=next;setState(next);
  },[]);
  const loseCall=useCallback(()=>{
    if(stateRef.current)install(phonePilotLostState(stateRef.current));
    setLost(true);setPollError('');setError('');
  },[install]);

  const load=useCallback(async()=>{
    try{
      const next:PhonePilotStatus=await request({action:'status'});
      setStatus(next);
      // Open on a tab that can work: USB when its hardware is ready, otherwise KAT Cloud (no local audio).
      if(!chosen.current&&!next.current){chosen.current=true;if(!usbReady(next))setConnection('kat');}
      if(next.current&&!stateRef.current){setCallId(next.current.id);install(next.current);}
      if(!next.cloneReady)setVoice('default');
    }catch(e){setError(message(e));}
  },[install]);
  useEffect(()=>{void load();},[load]);
  useEffect(()=>{
    if(!callId||lost||state&&!phonePilotPolls(state.phase))return;
    let stopped=false,running=false,timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      if(running)return;
      running=true;
      clearTimeout(timer);
      if(!action.current){
        const before=revision.current;
        try{
          const next:PhonePilotState=await request({action:'state',id:callId});
          if(!stopped&&before===revision.current){install(next);setPollError('');}
        }catch(e){if(!stopped&&before===revision.current){
          if(message(e)===PHONE_PILOT_ATTEMPT_MISSING){loseCall();return;}
          setPollError('통화 상태를 확인하지 못했습니다. 전화 앱을 확인하세요.');
        }}
      }
      running=false;
      if(!stopped)timer=setTimeout(poll,phonePilotPollMs(stateRef.current?.phase??''));
    };
    timer=setTimeout(poll,phonePilotPollMs(state?.phase??''));
    // A window coming back (App Nap, occlusion) reports in at once so the host heartbeat does not lapse.
    const wake=()=>{if(document.visibilityState==='visible')void poll();};
    document.addEventListener('visibilitychange',wake);
    window.addEventListener('focus',wake);
    return()=>{stopped=true;clearTimeout(timer);document.removeEventListener('visibilitychange',wake);window.removeEventListener('focus',wake);};
  },[callId,lost,state?.phase,install,loseCall]);
  useLayoutEffect(()=>{
    if(transcript.current&&follow.current)transcript.current.scrollTop=transcript.current.scrollHeight;
  },[state?.captions]);
  useLayoutEffect(()=>{if(body.current)body.current.scrollTop=0;},[connection]);

  const perform=async(op:string,fields:Record<string,unknown>={},id=callId)=>{
    if(action.current)return false;
    action.current=true;revision.current++;setBusy(true);setError('');setPollError('');
    try{
      install(await request({action:op,id,...fields}));
      return true;
    }catch(e){
      if(op!=='start'&&op!=='kakao.start'&&message(e)===PHONE_PILOT_ATTEMPT_MISSING){
        // Confirming the end of a call the host already forgot needs nothing more from it.
        if(op==='ended'&&stateRef.current?.phase==='unknown')reset();else loseCall();
        return false;
      }
      setError(message(e));
      if(op==='start'||op==='kakao.start') {
        try {install(await request({action:'state',id}));}
        catch {setCallId('');}
      }
      return false;
    }finally{action.current=false;setBusy(false);}
  };
  const start=()=>{
    if(!ready||!plan||action.current)return;
    const id=crypto.randomUUID();
    setCallId(id);
    void perform('start',{...plan,voice},id);
  };
  const startKakao=(token:string)=>{
    if(action.current)return;
    const id=crypto.randomUUID();
    setCallId(id);
    void perform('kakao.start',{token},id);
  };
  // Explicit click only: the host sets the recorded microphone back after the call audio has stopped.
  const restoreInput=async()=>{
    if(action.current)return;
    action.current=true;setBusy(true);setError('');
    try{
      const result:{restored:string}=await request({action:'kakao.restore-input'});
      setRestored(`시스템 기본 입력을 ${result.restored}(으)로 되돌렸습니다.`);
      setStatus(previous=>previous&&{...previous,inputRestore:undefined});
    }catch(e){setError(message(e));}
    finally{action.current=false;setBusy(false);}
  };
  // 「Gemini 키 확인」: an explicit Live probe before the first call (the dial runs the same check again).
  const checkGemini=async()=>{
    if(action.current)return;
    action.current=true;setBusy(true);setError('');
    try{setGeminiCheck(await request({action:'gemini.check'}));}
    catch(e){setError(message(e));}
    finally{action.current=false;setBusy(false);}
  };
  const restoreButton=(name:string)=><button type="button" disabled={busy} onClick={()=>void restoreInput()}>내 마이크({name})로 되돌리기</button>;
  const edit=(key:'name'|'number'|'purpose',value:string)=>{
    setConfirm(false);
    setDraft(previous=>({...previous,[key]:value,...(key==='number'?{numberHint:undefined}:{})}));
  };
  const plan=validatePhoneDraft(draft);
  const ready=!!(status&&usbReady(status)&&status.gemini&&status.koreanVoice!==false&&!status.busy&&!voiceBusy&&!busy);
  const phase=state?.phase;
  const kakaoCall=state?.channel==='kakao';
  // The Phone-app line and KakaoTalk voice talk share this state; the label says which one ended (KAT has its own, DockDelegatedPhoneKat).
  useDeviceNotifyCallEnded(phase,kakaoCall?'kakao':'usb');
  const app=kakaoCall?'카카오톡':'전화 앱';
  const closeable=!state||terminal.has(state.phase)||state.phase==='human';
  const live=state?phoneLiveLine(state.phase,state.captions):undefined;
  const lines=state?phoneTranscriptCaptions(state.captions,live):[];
  const checklist=status?phoneReadinessChecklist(status,geminiCheck):[];
  const reset=()=>{stateRef.current=undefined;setState(undefined);setCallId('');setLost(false);setConfirm(false);setNote('');setError('');setRestored('');void load();};

  return <section className="az-delegated-phone" aria-label="대신 전화">
    <header><strong>대신 전화</strong>{state&&<span>{kakaoCall?'카카오 보이스톡':'iPhone 회선'}</span>}
      {closeable&&<button type="button" disabled={busy} onClick={close} aria-label="대신 전화 닫기">닫기</button>}
    </header>
    {!state&&<div className="az-delegated-phone__connections" role="group" aria-label="통화 연결 방식">
      {connections.map(({id,label})=><button key={id} type="button" aria-pressed={connection===id}
        disabled={busy||!!callId} onClick={()=>{chosen.current=true;if(id!==connection){setConnection(id);setConfirm(false);setSettings(false);}}}>{label}</button>)}
    </div>}
    {(error||pollError)&&<p role="alert">{error||pollError}</p>}
    {restored&&<p role="status">{restored}</p>}
    {!state&&status?.inputRestore&&!restored&&<div className="az-delegated-phone__restore">
      <p role="status">지난 카카오 보이스톡 뒤 시스템 기본 입력이 아직 BlackHole입니다. 다른 앱의 마이크가 조용할 수 있습니다.</p>
      {restoreButton(status.inputRestore)}
    </div>}
    {!state?<div ref={body} className="az-delegated-phone__body">
      {connection==='kakao'&&status&&phoneReadinessNotes(status,false).map(note=><p key={note} role="status">{note}</p>)}
      {connection==='kat'?<DockDelegatedPhoneKat request={request}/>:connection==='kakao'?<DockDelegatedPhoneKakao request={request}
        start={startKakao} disabled={busy||voiceBusy||!!status?.busy} initial={initial} error=""/>:<>
      <p>Mac의 전화 앱이 iPhone 회선으로 전화를 겁니다. 통화는 USB가 아니라 Wi‑Fi·Bluetooth의 ‘다른 기기에서 통화’로 오갑니다. 상대가 동의하면 Gemini가 통화를 이어갑니다.</p>
      <details className="az-delegated-phone__checklist">
        <summary>준비 사항</summary>
        <ul>
          <li>iPhone과 Mac이 같은 Apple 계정에 로그인돼 있고 Wi‑Fi와 Bluetooth가 켜져 있어야 합니다.</li>
          <li>iPhone 설정 → 앱 → 전화 → 다른 기기에서 통화에서 이 Mac을 허용하세요.</li>
          <li>iPhone을 USB로 연결하세요. USB는 iPhone이 옆에 있는지 확인하는 데만 씁니다.</li>
          <li>BlackHole 2ch를 설치하고 Mac을 재시동하세요. 16ch·64ch는 쓸 수 없습니다.</li>
          <li>Mac 내장 스피커로 듣고 덮개를 열어 두세요. 상대 목소리가 스피커로 들리며, AirPods·블루투스·모니터 스피커는 지원하지 않습니다.</li>
          <li>통화가 끝나면 전화 앱 비디오 메뉴의 마이크를 평소 마이크로 되돌리세요.</li>
        </ul>
      </details>
      {!status?<p role="status">전화 앱과 오디오 연결 확인 중…</p>:<>
        <ul className="az-delegated-phone__ready" aria-label="발신 전 점검">
          {/* Calm: passed items fold into one line; what needs the person comes first, with its named fix. */}
          {checklist.some(item=>item.state==='ok')&&<li data-state="ok"><span aria-hidden="true">✓</span>
            <span><b>확인됨</b><small>{checklist.filter(item=>item.state==='ok').map(item=>item.label).join(' · ')}</small></span></li>}
          {[...checklist.filter(item=>item.state==='fix'),...checklist.filter(item=>item.state==='later')].map(item=><li key={item.id} data-state={item.state}>
            <span aria-hidden="true">{item.state==='fix'?'!':'·'}</span>
            <span><b>{item.label}</b>{item.state==='fix'?' · 고칠 것':' · 통화 때 확인'}{item.fix&&<small>{item.fix}</small>}</span>
          </li>)}
        </ul>
        {status.busy&&status.busyReason&&<p role="status">{status.busyReason}</p>}
        {voiceBusy&&<p role="status">현재 음성 대화를 종료한 뒤 시작하세요.</p>}
      </>}
      <button type="button" disabled={busy} onClick={()=>{setGeminiCheck(undefined);void load();}}>연결 다시 확인</button>
      {status?.gemini&&<button type="button" disabled={busy||!!status.busy||voiceBusy} onClick={()=>void checkGemini()}>Gemini 키 확인</button>}
      {status?.supported&&<button type="button" disabled={busy||voiceBusy||status.busy}
        aria-expanded={settings} onClick={()=>{setSettings(v=>!v);setConfirm(false);}}>내 목소리 설정</button>}
      {settings&&!voiceBusy?<DockDelegatedPhoneVoice registered={!!status?.cloneReady} request={request} onChange={()=>void load()}/>:
        <form onSubmit={e=>{e.preventDefault();if(ready&&plan)setConfirm(true);}}>
          <label>받는 사람<input value={draft.name} maxLength={80} onChange={e=>edit('name',e.target.value)} required/></label>
          <label>전화번호<input value={draft.number} type="tel" maxLength={35} onChange={e=>edit('number',e.target.value)} required/></label>
          {draft.numberHint&&<p role="status">{draft.numberHint}</p>}
          <label>통화 목적<textarea value={draft.purpose} maxLength={400} rows={2} onChange={e=>edit('purpose',e.target.value)} required/></label>
          <label>이번 통화 음성<select value={voice} onChange={e=>{setVoice(e.target.value==='personal'?'personal':'default');setConfirm(false);}}>
            <option value="default">Gemini 기본 음성</option>
            {status?.cloneReady&&<option value="personal">내 합성 음성</option>}
          </select></label>
          {confirm&&plan?<div>
            <p><b>{plan.name}</b> · <bdi>{plan.number}</bdi>에 iPhone으로 전화를 겁니다. 상대가 동의하면 Gemini에 음성을 보내고 실시간으로 필사합니다.</p>
            <button type="button" className="az-delegated-phone__primary" disabled={!ready} onClick={start}>확인하고 전화 걸기</button>{' '}
            <button type="button" disabled={busy} onClick={()=>setConfirm(false)}>취소</button>
          </div>:<button type="submit" className="az-delegated-phone__primary" disabled={!ready||!plan}>발신 내용 확인</button>}
        </form>}
      </>}
    </div>:<>
      <div className="az-delegated-phone__body">
        <p className="az-delegated-phone__recipient"><b>{state.plan?.name}</b>{state.plan?.number&&<> · <bdi>{state.plan.number}</bdi></>}<br/>{state.plan?.purpose}</p>
        <p role={phase==='unknown'||phase==='handoff-unconfirmed'?'alert':'status'}>{state.notice}</p>
        {state.needsRoute&&<p>{kakaoCall?<>카카오톡 통화 화면에서 <b>{state.plan?.name??'확인한 상대'}</b> 님과 보이스톡이 연결됐는지 확인하세요. </>:null}
          연결된 상대에게 AI 대화와 실시간 필사에 동의받으세요. {kakaoCall?'Mac 시스템 설정 → 사운드에서':'Mac 전화 앱의 비디오 메뉴에서'} 입력은 BlackHole 2ch, 출력은 Mac 내장 스피커를 선택한 뒤 AI를 시작하세요.</p>}
        {state.handoffReady&&<p>{kakaoCall?'Mac 시스템 설정 → 사운드에서':'전화 앱에서'} 마이크를 Mac 또는 헤드셋으로 바꾸고 상대에게 말해 보세요.</p>}
        {state.endingOnPhone&&<p>{app}에서 통화를 끊고 아래에서 종료를 확인하세요.{kakaoCall&&!state.restoreInput?' 사운드 설정에서 평소 쓰는 마이크로 돌려놓으세요.':''}</p>}
        {live&&<div className="az-delegated-phone__live" data-who={live.who} aria-live="polite">
          <b>{live.label}</b>{live.text&&<span>{live.text}</span>}
        </div>}
        {!!lines.length&&<ol ref={transcript} aria-label="실시간 통화 자막" className="az-delegated-phone__captions" tabIndex={0}
          onScroll={e=>{const el=e.currentTarget;follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<8;}}>
          {lines.map((line,i)=><li key={i} data-speaker={line.speaker}><b>{line.speaker==='peer'?'상대방':'아젠투지'}{line.final?'':' · 필사 중'}</b>{line.text}</li>)}
        </ol>}
        {phase==='ai'&&<form onSubmit={e=>{e.preventDefault();void perform('steer',{text:note}).then(ok=>{if(ok)setNote('');});}}>
          <label>AI에만 전달할 추가 지시<input value={note} maxLength={240} onChange={e=>setNote(e.target.value)}/></label>
          <button type="submit" disabled={busy||!note.trim()}>추가 지시 보내기</button>
          {state.steering&&<p role="status">전달한 지시 · {state.steering}</p>}
        </form>}
        {state.outcome&&<p>{state.outcome}</p>}
      </div>
      <footer className="az-delegated-phone__actions">
        {state.needsRoute&&<button type="button" className="az-delegated-phone__primary" disabled={busy} onClick={()=>void perform('connected')}>연결·동의 확인, AI 시작</button>}
        {state.needsRoute&&<button type="button" disabled={busy} onClick={()=>void perform('no-answer')}>상대가 받지 않음</button>}
        {(phase==='ai'||phase==='starting-ai')&&<button type="button" className="az-delegated-phone__primary" disabled={busy} onClick={()=>void perform('takeover')}>내가 이어받기</button>}
        {state.handoffReady&&<button type="button" disabled={busy} onClick={()=>void perform('human')}>내 목소리 연결 확인</button>}
        {phase==='unknown'||state.endingOnPhone?<button type="button" disabled={busy} onClick={()=>lost?reset():void perform('ended').then(ok=>{if(ok&&phase==='unknown')reset();})}>{app}에서 종료 확인</button>:
          phase&&!terminal.has(phase)&&<button type="button" className="az-delegated-phone__end" disabled={busy||phase==='ending'} onClick={()=>void perform('end')}>통화 종료하기</button>}
        {phase&&terminal.has(phase)&&phase!=='unknown'&&<button type="button" onClick={reset}>새 통화</button>}
        {kakaoCall&&state.restoreInput&&!restored&&restoreButton(state.restoreInput)}
        {!lost&&(phase==='unknown'||phase==='handoff-unconfirmed')&&<button type="button" disabled={busy} onClick={()=>void perform('show')}>{app} 열기</button>}
      </footer>
    </>}
  </section>;
}
