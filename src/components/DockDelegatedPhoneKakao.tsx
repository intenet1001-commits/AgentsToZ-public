import React,{useCallback,useEffect,useRef,useState} from 'react';
import {AiTerminalServerResponseError} from '../aiTerminalClient';
import type {KakaoDialTarget,KakaoVoiceTalkStatus} from '../delegatedPhonePilotProtocol';

const copy: Record<KakaoVoiceTalkStatus,string> = {
  'not-installed':'이 Mac에 카카오톡이 설치되어 있지 않습니다.',
  installed:'카카오톡이 설치되어 있습니다.',
  running:'카카오톡이 실행 중입니다. 로그인 상태는 카카오톡에서 확인할 수 있습니다.',
};

export function DockDelegatedPhoneKakao({request,start,disabled,initial,error:callError}:{
  request(body:Record<string,unknown>):Promise<any>;
  start(token:string):void;
  disabled:boolean;
  initial:{name:string;purpose:string};
  error:string;
}) {
  const [status,setStatus]=useState<KakaoVoiceTalkStatus>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [name,setName]=useState(initial.name);
  const [purpose,setPurpose]=useState(initial.purpose);
  const [target,setTarget]=useState<KakaoDialTarget>();
  const pending=useRef(false);

  const perform=useCallback(async (action:'kakao.status'|'kakao.open')=>{
    if(pending.current)return;
    pending.current=true;
    setBusy(true);setError('');
    try { setStatus((await request({action})).status); }
    catch(e) { setError(e instanceof AiTerminalServerResponseError ? e.message : '카카오톡 연결 상태를 확인하지 못했습니다.'); }
    finally { pending.current=false;setBusy(false); }
  },[request]);
  useEffect(()=>{void perform('kakao.status');},[perform]);

  async function prepare() {
    if(pending.current||disabled||!name.trim()||!purpose.trim())return;
    pending.current=true;
    setTarget(undefined);setBusy(true);setError('');
    try { setTarget(await request({action:'kakao.prepare',name,purpose})); }
    catch(e) { setError(e instanceof AiTerminalServerResponseError?e.message:'카카오톡 상대를 확인하지 못했습니다.'); }
    finally { pending.current=false;setBusy(false); }
  }

  return <>
    <p>이 Mac의 카카오톡에서 친구를 찾아 보이스톡을 겁니다. 연결 후 상대가 동의하면 Gemini가 대신 대화합니다.</p>
    <p role="status">{busy?'카카오톡 확인 중…':status&&copy[status]}</p>
    <div className="az-delegated-phone__connection-buttons">
      <button type="button" className="az-delegated-phone__primary" disabled={busy||status==='not-installed'}
        onClick={()=>void perform('kakao.open')}>카카오톡 열기</button>
      <button type="button" disabled={busy} onClick={()=>void perform('kakao.status')}>설치 상태 다시 확인</button>
    </div>
    <form onSubmit={event=>{event.preventDefault();void prepare();}}>
      <label>카카오톡 친구 이름<input value={name} maxLength={80} required disabled={busy||disabled}
        onChange={e=>{setName(e.target.value);setTarget(undefined);}}/></label>
      <label>통화 목적<textarea value={purpose} maxLength={400} rows={2} required disabled={busy||disabled}
        onChange={e=>{setPurpose(e.target.value);setTarget(undefined);}}/></label>
      {target?<div>
        <p>카카오톡에서 <strong>{target.name}</strong>의 대화방을 확인했습니다.</p>
        <button type="button" className="az-delegated-phone__primary" disabled={busy||disabled}
          onClick={()=>{setTarget(undefined);start(target.token);}}>확인하고 보이스톡 걸기</button>{' '}
        <button type="button" disabled={busy||disabled} onClick={()=>setTarget(undefined)}>취소</button>
      </div>:<button type="submit" disabled={busy||disabled||status!=='running'||!name.trim()||!purpose.trim()}>카카오톡 친구 찾기</button>}
    </form>
    {(error||callError)&&<p role="alert">{error||callError}</p>}
  </>;
}
