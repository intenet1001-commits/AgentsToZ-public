import React,{useCallback,useRef,useState} from 'react';
import {isTauri} from '@tauri-apps/api/core';
import {getCurrentWindow} from '@tauri-apps/api/window';
import {openMacScreen} from './useViewerHelper';
import type {CommunityDevicePlatform} from './communityDevicePlatform';

/** The words, kept here so the test reads the same ones. One status line, one button, one next step. */
export const OPEN_MAC_SCREEN_COPY={
  button:'화면 보기',
  opening:'여는 중…',
  windows:'Windows 화면 보기는 준비 중',
  /** 2026-11-09: a device that has not reported its OS (「OS 확인 전」: an older app, or one not open yet) got no button and no word.
   *  Named, never 「이 기기」: the Workroom's device row labels this Mac's own tab 「이 기기」 (WorkroomDeviceSwitch.tsx). */
  unknownOs:(name:string)=>`‘${name}’ 기기가 아직 OS를 알려 주지 않아 「화면 보기」가 없습니다 · 그 기기에서 최신 AgentsToZ를 열면 나타납니다.`,
  opened:(name:string)=>`‘${name}’ 화면을 Viewer에서 엽니다. 연결 결과는 Viewer 창에서 확인하세요.`,
  unverified:'Viewer 열기를 요청했습니다. Dock에서 AgentsToZ Viewer를 확인하세요.',
  /** 2026-11-09: the Viewer's update waits because it runs, so the older copy came forward as it is (nothing is quit). */
  olderViewer:(name:string)=>`이전 버전 Viewer가 열려 있어 ‘${name}’ 화면이 바로 열리지 않을 수 있습니다 · 연결을 마친 뒤 Viewer를 ⌘Q로 끝내고 「화면 보기」를 다시 누르면 새 버전으로 엽니다.`,
} as const;

/** The one line after a press: an older Viewer is named first, whatever else the answer says. */
export function openMacScreenLine(result:{verified:boolean;olderViewer?:boolean}|null|undefined,name:string):string{
  if(result?.olderViewer)return OPEN_MAC_SCREEN_COPY.olderViewer(name);
  return result?.verified?OPEN_MAC_SCREEN_COPY.opened(name):OPEN_MAC_SCREEN_COPY.unverified;
}

/** Only where a person sees the community's Macs; Rust refuses every other window (screen_helper.rs `caller_allowed`). */
export const OPEN_MAC_SCREEN_WINDOWS=['main','agentstoz-rooms'] as const;

/** What the button shows for a device: a Mac can be opened, a Windows PC says it is not ready, a device whose OS is not
 *  known yet says why there is no button (never a dead one), and anything else (Linux) shows nothing. A Windows PC opens a
 *  Mac the same way (2026-11-10): in its own Viewer window (src-tauri/src/screen_viewer_windows.rs). */
export function openMacScreenOffer(platform:CommunityDevicePlatform|null|undefined,native:boolean,windowLabel:string):'mac'|'windows'|'unknown'|null{
  if(!native||!(OPEN_MAC_SCREEN_WINDOWS as readonly string[]).includes(windowLabel))return null;
  return platform==='darwin'?'mac':platform==='win32'?'windows':platform==null?'unknown':null;
}

function currentWindowLabel(){try{return getCurrentWindow().label;}catch{return '';}}

/**
 * 「화면 보기」 beside a community Mac (2026-11-08, Revision 7): opens that Mac's screen in AgentsToZ Viewer, as one more window
 * beside any already open. Only the opaque community device id leaves here; the Viewer decides, from its own signed list and
 * current device trust, whether it opens.
 */
export function OpenMacScreenButton({deviceId,platform,name,buttonClass,hintClass}:{deviceId:string;platform:CommunityDevicePlatform|null|undefined;
  name:string;buttonClass:string;hintClass:string}){
  const offer=openMacScreenOffer(platform,isTauri(),currentWindowLabel());
  const busy=useRef(false),[opening,setOpening]=useState(false),[line,setLine]=useState(''),[failed,setFailed]=useState(false);
  const open=useCallback(async()=>{
    if(busy.current)return;busy.current=true;setOpening(true);setLine('');setFailed(false);
    try{setLine(openMacScreenLine(await openMacScreen(deviceId),name));}
    catch(e){setFailed(true);setLine(String(e));}
    finally{busy.current=false;setOpening(false);}
  },[deviceId,name]);
  if(!offer)return null;
  if(offer==='unknown')return <span className={hintClass} data-testid="open-mac-screen-note" data-reason="os-unknown">{OPEN_MAC_SCREEN_COPY.unknownOs(name)}</span>;
  if(offer==='windows')return <>
    <button type="button" className={buttonClass} disabled data-testid="open-mac-screen" data-device={deviceId}>{OPEN_MAC_SCREEN_COPY.button}</button>
    <span className={hintClass} data-testid="open-mac-screen-note">{OPEN_MAC_SCREEN_COPY.windows}</span>
  </>;
  return <>
    <button type="button" className={buttonClass} disabled={opening} data-testid="open-mac-screen" data-device={deviceId} onClick={()=>void open()}>
      {opening?OPEN_MAC_SCREEN_COPY.opening:OPEN_MAC_SCREEN_COPY.button}</button>
    {line&&<span className={hintClass} role={failed?'alert':'status'} data-testid="open-mac-screen-note">{line}</span>}
  </>;
}
