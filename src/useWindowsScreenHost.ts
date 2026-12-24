import {useCallback,useEffect,useRef,useState} from 'react';
import {invoke,isTauri} from '@tauri-apps/api/core';

export type WindowsScreenHostPhase='off'|'preparing'|'no-watcher'|'ready'|'unavailable';
export interface WindowsScreenPhoneQr{text:string;expiresInSecs:number;phase:'waiting'|'confirm';sas:string|null;deviceName:string|null;deviceModel:string|null}
export interface WindowsScreenPhone{id:string;name:string;model:string;registeredAt:number;expiresAt:number}
export interface WindowsScreenHostStatus{
  supported:boolean;configured:boolean;registered:boolean;sharing:boolean;phase:WindowsScreenHostPhase;code:string|null;
  watchers:number;inputHeld:boolean;session:{controllerName:string;canControl:boolean;mobile:boolean;since:number}|null;
  pushConfigured:boolean;phoneWatching:boolean;notice:string|null;qr:WindowsScreenPhoneQr|null;phones:WindowsScreenPhone[];phonesError:string|null;
}
type Action='set_windows_screen_host_sharing'|'pause_windows_screen_host_input'|'resume_windows_screen_host_input'|'end_windows_screen_host_session'
  |'start_windows_screen_phone_qr'|'approve_windows_screen_phone_qr'|'cancel_windows_screen_phone_qr'|'revoke_windows_screen_phone';

/**
 * This PC as a community Screen receiver (src-tauri/src/windows_screen_host.rs). Read while mounted and every few
 * seconds after (every second while a QR is open); every change is a button the person pressed. Turning on, handing
 * input back and approving a phone ask Windows Hello in the native command, so a cancelled prompt comes back here as an error.
 */
export function useWindowsScreenHost(){
  const native=isTauri(),busy=useRef(false);
  const [status,setStatus]=useState<WindowsScreenHostStatus|null>(null),[failed,setFailed]=useState(false),[pending,setPending]=useState<Action|null>(null),[error,setError]=useState('');
  const refresh=useCallback(()=>{if(!native||document.hidden)return;void invoke<WindowsScreenHostStatus>('get_windows_screen_host')
    .then(value=>{setStatus(value??null);setFailed(false);}).catch(()=>setFailed(true));},[native]);
  const qrOpen=!!status?.qr;
  useEffect(()=>{if(!native)return;refresh();const timer=window.setInterval(refresh,qrOpen?1000:3000);return()=>clearInterval(timer);},[native,refresh,qrOpen]);
  const run=useCallback(async(action:Action,args?:Record<string,unknown>)=>{
    if(busy.current)return;busy.current=true;setPending(action);setError('');
    try{setStatus(await invoke<WindowsScreenHostStatus>(action,args));}
    catch(e){setError(String(e));}finally{busy.current=false;setPending(null);refresh();}
  },[refresh]);
  return {status,failed,pending,error,
    setSharing:(on:boolean)=>run('set_windows_screen_host_sharing',{on}),
    pauseInput:()=>run('pause_windows_screen_host_input'),
    resumeInput:()=>run('resume_windows_screen_host_input'),
    endSession:()=>run('end_windows_screen_host_session'),
    startQr:()=>run('start_windows_screen_phone_qr'),
    approveQr:()=>run('approve_windows_screen_phone_qr'),
    cancelQr:()=>run('cancel_windows_screen_phone_qr'),
    revokePhone:(id:string)=>run('revoke_windows_screen_phone',{id})};
}
