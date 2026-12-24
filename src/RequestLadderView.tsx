import {useCallback,useEffect,useState,useSyncExternalStore} from 'react';
import {commonMemoryUuid} from './commonMemoryCrypto';
import type {MobileWorkspaceRequest,MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {ladderRows,type LadderTrack} from './requestLadder';
import {REQUEST_ALERTS_ACTION,REQUEST_ALERTS_COPY,readRequestAlertsConsent,requestAlertsDevice,requestAlertsScreenLine,writeRequestAlertsConsent,type RequestAlertsWatch} from './requestAlerts';
import {workroomEffortUnsupported} from './workroomEffortView';

/**
 * The status ladder as one list (src/requestLadder.ts). The Mac's rooms window and the phone draw this same element with
 * their own time format and CSS; the words come from the shared module.
 */
export function RequestLadderView({track,receiver,format,className}:{track:LadderTrack;receiver?:string;format:(ms:number)=>string;className?:string}){
  return <ol className={'request-ladder'+(className?' '+className:'')} aria-label="진행 단계" data-testid="request-ladder" data-step={track.step}>
    {ladderRows(track,receiver).map(row=><li key={row.step} data-step={row.step} data-state={row.state} aria-current={row.state==='current'?'step':undefined}>
      <span className="request-ladder__label">{row.label}</span>
      {row.at!==null&&<time dateTime={new Date(row.at).toISOString()}>{format(row.at)}</time>}
    </li>)}
  </ol>;
}

/** The phone's consent and its last note, shared by every switch on the page. */
type State={enabled:boolean;note:string};
let state:State={enabled:false,note:''};
let loaded=false;
const listeners=new Set<()=>void>();
function snapshot():State{
  if(!loaded){loaded=true;try{state={enabled:readRequestAlertsConsent(localStorage),note:''};}catch{state={enabled:false,note:''};}}
  return state;
}
function set(next:Partial<State>){state={...snapshot(),...next};for(const listen of listeners)listen();}
function subscribe(listen:()=>void){listeners.add(listen);return ()=>{listeners.delete(listen);};}
export function useRequestAlertsConsent():State{return useSyncExternalStore(subscribe,snapshot,snapshot);}

export type RequestAlertsSend=(workspace:MobileWorkspaceRequest['workspace'])=>Promise<MobileWorkspaceResult>;
/** A sender over the page's transport: one fresh request ID per press (registering again is harmless — same watch). */
export function requestAlertsSender(transport:(request:MobileWorkspaceRequest)=>Promise<unknown>,targetId:string|undefined):RequestAlertsSend|undefined{
  if(!targetId)return undefined;
  return async workspace=>await transport({operation:'workspace',requestId:commonMemoryUuid(),targetId,workspace}) as MobileWorkspaceResult;
}
function device():string{return requestAlertsDevice(localStorage,commonMemoryUuid);}

/**
 * After a request the Mac acknowledged: register its watch when this phone consented. Never blocks the send itself, never
 * resends anything; a failure only leaves a note (the ladder on the screen still works).
 */
export async function watchRequest(send:RequestAlertsSend|undefined,watch:RequestAlertsWatch):Promise<void>{
  if(!send||!snapshot().enabled)return;
  try{
    const answer=await send({action:REQUEST_ALERTS_ACTION,requestAlerts:{device:device(),watch}});
    if(!answer.requestAlerts)throw Error('no answer');
    set({note:requestAlertsScreenLine(answer.requestAlerts)});
  }catch(error){set({note:workroomEffortUnsupported(error)?REQUEST_ALERTS_COPY.olderMac:REQUEST_ALERTS_COPY.failed});}
}

/** The per-phone switch with its consent sentence. OFF by default; turning it off drops this phone's watches on that Mac. */
export function RequestAlertsSwitch({send}:{send?:RequestAlertsSend}){
  const {enabled,note}=useRequestAlertsConsent();
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState('');
  useEffect(()=>{
    const storage=(event:StorageEvent)=>{if(event.key===null||event.key.startsWith('agentstoz.request-alerts'))try{set({enabled:readRequestAlertsConsent(localStorage)});}catch{/* keep */}};
    window.addEventListener('storage',storage);
    return ()=>window.removeEventListener('storage',storage);
  },[]);
  const toggle=useCallback(async(next:boolean)=>{
    setProblem('');
    try{writeRequestAlertsConsent(localStorage,next);}catch{setProblem('이 휴대폰에 선택을 저장하지 못했습니다.');return;}
    set({enabled:next,note:''});
    if(next||!send)return;
    setBusy(true);
    try{await send({action:REQUEST_ALERTS_ACTION,requestAlerts:{device:device(),off:true}});}
    catch(error){if(!workroomEffortUnsupported(error))setProblem('연결한 Mac에 끄기를 전하지 못했습니다. 이미 등록한 요청은 알림이 갈 수 있습니다.');}
    finally{setBusy(false);}
  },[send]);
  return <div className="request-alerts" data-testid="request-alerts">
    <label className="request-alerts__switch">
      <input type="checkbox" role="switch" data-testid="request-alerts-toggle" checked={enabled} disabled={busy}
        onChange={event=>void toggle(event.target.checked)}/>
      <span>{REQUEST_ALERTS_COPY.label}</span>
    </label>
    <p className="request-alerts__consent" data-testid="request-alerts-consent">{REQUEST_ALERTS_COPY.consent}</p>
    {enabled&&<p className="request-alerts__limits">{REQUEST_ALERTS_COPY.limits}</p>}
    {enabled&&note&&<p className="request-alerts__note" role="status" data-testid="request-alerts-note">{note}</p>}
    {problem&&<p className="request-alerts__note" role="alert">{problem}</p>}
  </div>;
}
