import {useEffect,useState} from 'react';
import {isTauri} from './lib/env';
import {MAIN_LINK_RESTART_POLL_MS,readMainLinkRestartNotice,type MainLinkRestartNotice} from './mainLinkRestartNotice';

/**
 * This Mac's 「다시 열어야 함」 reason for a Mac surface that is not the rooms window (the voice dock, 2026-12-06 F3): read from
 * `/api/device-health` while the page is visible, every 30 seconds. Off (`enabled=false`) on the phone and in a browser,
 * where there is no local Main link to report. Reading changes nothing and relinks nothing (C21). The notice also says what is
 * lost — other devices' work in a community, desktop effort automation (2026-12-12) — for `mainLinkRestartText`.
 */
export function useMainLinkRestart(enabled:boolean):MainLinkRestartNotice|null{
  const [reason,setReason]=useState<MainLinkRestartNotice|null>(null);
  useEffect(()=>{
    if(!enabled)return;
    let alive=true,reading=false,timer:ReturnType<typeof setTimeout>|undefined;
    const base=isTauri()?'http://127.0.0.1:3001':'';
    // One read at a time and one timer: a visibility change during a read does not start a second chain.
    const read=async()=>{
      if(reading)return;
      reading=true;clearTimeout(timer);
      try{
        if(document.visibilityState==='visible'){
          const next=await readMainLinkRestartNotice((url,init)=>fetch(url,init),base);
          if(alive&&next!==undefined)setReason(next);
        }
      }finally{
        reading=false;
        if(alive)timer=setTimeout(()=>void read(),MAIN_LINK_RESTART_POLL_MS);
      }
    };
    const onVisible=()=>{if(document.visibilityState==='visible')void read();};
    void read();
    document.addEventListener('visibilitychange',onVisible);
    return ()=>{alive=false;clearTimeout(timer);document.removeEventListener('visibilitychange',onVisible);};
  },[enabled]);
  return enabled?reason:null;
}
