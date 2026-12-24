import {useCallback,useEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
import {isTauri} from './lib/env';
import './LocalApiStatusBar.css';

/**
 * The installed app's bundled local API (127.0.0.1:3001) as its Rust supervisor sees it (`src-tauri/src/sidecar_revive.rs`).
 * Starting, ready and reviving are silent; only a held port (`blocked`) or a crash loop the supervisor stopped
 * reviving (`gave_up`) shows one thin, non-modal bar. 다시 시도 clears the quick-death count; it never stops whatever
 * holds port 3001.
 */
export type LocalApiBlockedReason='incompatible'|'foreign'|'unresponsive';
export type LocalApiSupervisorState=
  |{state:'starting'}
  |{state:'ready'}
  |{state:'reviving'}
  |{state:'blocked';reason:LocalApiBlockedReason}
  |{state:'gave_up';reason:string;line:string|null};

export const LOCAL_API_SUPERVISOR_STATE_EVENT='local-api-supervisor-state';
export const LOCAL_API_SUPERVISOR_STATE_COMMAND='local_api_supervisor_state';
export const LOCAL_API_SUPERVISOR_RETRY_COMMAND='retry_local_api_sidecar';

const BLOCKED_REASONS:readonly LocalApiBlockedReason[]=['incompatible','foreign','unresponsive'];

/** Accepts only the command/event contract; anything else is treated as unknown (no bar). */
export function normalizeLocalApiSupervisorState(value:unknown):LocalApiSupervisorState|null{
  if(!value||typeof value!=='object')return null;
  const raw=value as Record<string,unknown>;
  switch(raw.state){
    case 'starting':case 'ready':case 'reviving':return {state:raw.state};
    case 'blocked':return BLOCKED_REASONS.includes(raw.reason as LocalApiBlockedReason)?{state:'blocked',reason:raw.reason as LocalApiBlockedReason}:null;
    case 'gave_up':return {state:'gave_up',reason:typeof raw.reason==='string'?raw.reason:'',line:typeof raw.line==='string'&&raw.line.trim()?raw.line:null};
    default:return null;
  }
}

export interface LocalApiStatusBarCopy {title:string;detail:string}

/** The bar's words, or null when nothing should be shown. */
export function localApiStatusBarCopy(state:LocalApiSupervisorState|null):LocalApiStatusBarCopy|null{
  if(state?.state==='gave_up')return {
    title:'로컬 API가 계속 종료됩니다',
    detail:state.line?`마지막 기록: ${state.line}`:'여러 번 다시 실행했지만 곧바로 종료되어 멈췄습니다.',
  };
  if(state?.state==='blocked')return state.reason==='incompatible'
    ?{title:'포트 3001을 다른 버전의 아젠투지 API가 쓰고 있습니다',detail:'이전 앱이나 개발용 API를 끈 뒤 다시 시도를 누르세요.'}
    :{title:'포트 3001을 다른 프로그램이 쓰고 있습니다',detail:'아젠투지는 그 프로그램을 끄지 않습니다. 직접 끈 뒤 다시 시도를 누르세요.'};
  return null;
}

const stateKey=(state:LocalApiSupervisorState|null)=>JSON.stringify(state);

export function LocalApiStatusBar(){
  const [state,setState]=useState<LocalApiSupervisorState|null>(null);
  const [retrying,setRetrying]=useState(false);
  const [retryFailed,setRetryFailed]=useState(false);
  const [dismissed,setDismissed]=useState<string|null>(null);
  const live=useRef(true);
  const tauri=isTauri();

  useEffect(()=>{
    if(!tauri)return;
    live.current=true;
    let unlisten:(()=>void)|null=null;
    let gotEvent=false;
    const accept=(value:unknown)=>{const next=normalizeLocalApiSupervisorState(value);if(next&&live.current)setState(next);};
    // Subscribe first so a change between the read and the subscription is not lost.
    void listen(LOCAL_API_SUPERVISOR_STATE_EVENT,event=>{gotEvent=true;accept(event.payload);})
      .then(stop=>{if(live.current)unlisten=stop;else stop();})
      .catch(()=>{})
      .finally(()=>{
        void invoke(LOCAL_API_SUPERVISOR_STATE_COMMAND)
          .then(value=>{if(!gotEvent)accept(value);})
          .catch(()=>{});
      });
    return ()=>{live.current=false;unlisten?.();};
  },[tauri]);

  const retry=useCallback(async()=>{
    if(retrying)return;
    setRetrying(true);setRetryFailed(false);
    try{
      const next=normalizeLocalApiSupervisorState(await invoke(LOCAL_API_SUPERVISOR_RETRY_COMMAND));
      if(next&&live.current)setState(next);
    }catch{
      if(live.current)setRetryFailed(true);
    }finally{
      if(live.current)setRetrying(false);
    }
  },[retrying]);

  if(!tauri)return null;
  const copy=localApiStatusBarCopy(state);
  if(!copy||dismissed===stateKey(state))return null;
  return <div className="local-api-status-bar" data-testid="local-api-status-bar" data-state={state?.state} role="status" aria-live="polite">
    <span className="local-api-status-bar__dot" aria-hidden="true"/>
    <span className="local-api-status-bar__text">
      <strong>{copy.title}</strong>
      <span className="local-api-status-bar__detail" title={copy.detail}>{retryFailed?'다시 시도하지 못했습니다. 잠시 뒤 다시 눌러 주세요.':copy.detail}</span>
    </span>
    <button type="button" className="local-api-status-bar__btn local-api-status-bar__btn--primary" data-testid="local-api-status-retry" disabled={retrying} onClick={()=>void retry()}>
      {retrying?'다시 시도하는 중…':'다시 시도'}
    </button>
    <button type="button" className="local-api-status-bar__btn" data-testid="local-api-status-dismiss" aria-label="로컬 API 알림 닫기" title="닫기 — 상태가 바뀌면 다시 보입니다" onClick={()=>setDismissed(stateKey(state))}>×</button>
  </div>;
}

export default LocalApiStatusBar;
