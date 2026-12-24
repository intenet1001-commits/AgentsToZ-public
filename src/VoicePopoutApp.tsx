import React,{useEffect,useRef,useState} from 'react';
import {DeviceNotifyCards,useDeviceNotifySurface} from './DeviceNotifySettings';
import {deviceNotifyLocal} from './deviceNotifyLocal';
import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
import {getCurrentWindow} from '@tauri-apps/api/window';
import {AgentsToZVoiceDock} from './components/AgentsToZVoiceDock';
import {AutomaticSaveNotice} from './AutomaticSaveNotice';
import {VoiceButton,OPEN_OPS_VOICE_EVENT} from './VoiceSessionPanel';
import {localVoiceTransport} from './voiceSessionClient';
import {voiceMediaClient} from './voiceMediaClient';
import {openWorkroomPopout} from './workroomPopoutClient';
import {workroomPopoutTitle} from './workroomPopout';
import {emptyVoicePopoutContext,VOICE_POPOUT_CONTEXT_EVENT,type VoicePopoutContext} from './voicePopout';
import type {VoiceActiveTarget} from './voiceSessionProtocol';
import {isMacHelpdeskSurface} from './helpdeskKnowledge';
import {isWindowsClient} from './clientPlatform';
import {isTauri} from '@tauri-apps/api/core';
import {Keyboard,LifeBuoy,Monitor} from 'lucide-react';
import {WorkModeControl} from './WorkModeControl';
import {terminalLocalRequest} from './aiTerminalClient';
import {PHONE_PILOT_PATH} from './delegatedPhonePilotProtocol';
import {openAgentstozRoomsWindow} from './agentstozRoomsWindow';
import {ROOM_CEO} from './agentstozRooms';
import './VoicePopoutApp.css';

export function VoicePopoutApp({panel=false}:{panel?:boolean}){
  // 「알림 · 이 기기」: this window's own card region (below) shows its notices — a 대신 전화 call's end — while the person looks at it;
  // otherwise they go to the Mac banner and the card waits here for their return.
  useDeviceNotifySurface('mac',deviceNotifyLocal);
  const [context,setContext]=useState<VoicePopoutContext>(emptyVoicePopoutContext),[error,setError]=useState('');
  const content=useRef<HTMLDivElement>(null);
  const opened=useRef('');
  const mac=isTauri()&&isMacHelpdeskSurface(true,navigator.platform);
  const windows=isTauri()&&isWindowsClient();
  const phonePilot=mac&&String(import.meta.env?.PROD)==='true';
  const [openingKeyboard,setOpeningKeyboard]=useState(false);
  useEffect(()=>{
    let stopped=false,closing=false;const offs:(()=>void)[]=[];
    const retain=(off:()=>void)=>{if(stopped)off();else offs.push(off);};
    const failed=(e:unknown)=>{if(!stopped)setError(String(e));};
    void listen<VoicePopoutContext>(VOICE_POPOUT_CONTEXT_EVENT,e=>setContext(e.payload)).then(retain).catch(failed);
    void listen('voice-dock:open-panel',()=>window.dispatchEvent(new Event(OPEN_OPS_VOICE_EVENT))).then(retain).catch(failed);
    if(mac)void listen('voice-dock:app-inactive',()=>void voiceMediaClient.stop(undefined,undefined,true)).then(retain).catch(failed);
    void invoke<VoicePopoutContext>('get_voice_dock_context').then(c=>{if(!stopped)setContext(c);}).catch(e=>{if(!stopped)setError(String(e));});
    void getCurrentWindow().onCloseRequested(async e=>{
      e.preventDefault();if(closing)return;closing=true;
      // stop() releases local media synchronously before waiting for its host receipt.
      try{
        await Promise.all([
          voiceMediaClient.stop(),
          phonePilot ? terminalLocalRequest(PHONE_PILOT_PATH,{action:'window-close'}).catch(()=>{}) : Promise.resolve(),
        ]);
        await invoke('close_voice_window');
      }catch(e){closing=false;failed(e);}
    }).then(retain).catch(failed);
    const openRoom=(e:Event)=>{
      const target=(e as CustomEvent<VoiceActiveTarget>).detail;
      if(target?.kind==='ops'){opened.current='';return;}
      if(target?.kind==='workroom'){
        const key=target.targetId+':'+target.sessionId;if(opened.current===key)return;opened.current=key;
        void openWorkroomPopout({targetId:target.targetId,sessionId:target.sessionId,agent:target.agent,bypassPermissions:false},workroomPopoutTitle(target.label,target.agent)).catch(e=>{if(opened.current===key)opened.current='';setError(String(e));});
      }
    };
    window.addEventListener('agentstoz:voice-workroom-opened',openRoom);
    window.addEventListener('agentstoz:voice-target-change',openRoom);
    return()=>{stopped=true;offs.forEach(off=>off());window.removeEventListener('agentstoz:voice-workroom-opened',openRoom);window.removeEventListener('agentstoz:voice-target-change',openRoom);};
  },[mac,phonePilot]);
  useEffect(()=>{
    const node=content.current;if(!node)return;let frame=0,last=0,lastViewport=0;
    const resize=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>{const height=Math.min(760,Math.max(116,Math.ceil(Math.max(node.scrollHeight,node.getBoundingClientRect().height))+4)),viewportHeight=window.innerHeight;if(Math.abs(height-last)<2&&Math.abs(viewportHeight-lastViewport)<2)return;last=height;lastViewport=viewportHeight;void invoke('resize_voice_window',{height,viewportHeight}).catch(e=>setError(String(e)));});};
    const observer=new ResizeObserver(resize);observer.observe(node);resize();
    window.addEventListener('resize',resize);
    return()=>{observer.disconnect();window.removeEventListener('resize',resize);cancelAnimationFrame(frame);};
  },[]);
  const action=(kind:'ops'|'device'|'helpdesk'|'ask-all'|'remote-desktops',key?:string)=>{void invoke('voice_dock_action',{kind,key:key??null}).catch(e=>setError(String(e)));};
  const openKeyboard=async()=>{
    if(openingKeyboard)return;
    setOpeningKeyboard(true);setError('');
    try{await invoke('voice_dock_action',{kind:'remote-keyboard',key:null});}
    catch(e){setError(String(e));}
    finally{setOpeningKeyboard(false);}
  };
  return <main className="voice-popout" aria-label="아젠투지 음성 독립 창"><div ref={content} className="voice-popout__content">
    {isTauri()&&<header className={`voice-popout__titlebar${mac?' voice-popout__titlebar--mac':windows?' voice-popout__titlebar--windows':''}`} data-tauri-drag-region>
      <span data-tauri-drag-region>아젠투지 호출</span>
      <WorkModeControl compact/>
      {mac&&<button type="button" className="voice-popout__keyboard" data-testid="voice-remote-desktops-open"
        aria-label="다른 Mac 열기" title="다른 Mac 열기" onClick={()=>action('remote-desktops')}>
        <Monitor size={16} aria-hidden="true"/>
      </button>}
      {mac&&<button type="button" className="voice-popout__keyboard" data-testid="voice-remote-keyboard-open"
        aria-label="원격 키보드 열기" title="원격 키보드 열기" disabled={openingKeyboard} onClick={()=>void openKeyboard()}>
        <Keyboard size={16} aria-hidden="true"/>
      </button>}
      {windows&&<button type="button" className="voice-popout__keyboard" disabled aria-label="Windows 원격 키보드는 준비 중" title="Windows 원격 키보드는 준비 중">
        <Keyboard size={16} aria-hidden="true"/>
      </button>}
      {mac&&<button type="button" data-testid="voice-helpdesk-open" onClick={()=>action('helpdesk')} aria-label="아젠투지 헬프데스크 열기"><LifeBuoy size={14} aria-hidden="true"/>헬프데스크</button>}
    </header>}
    {error&&<p role="alert">{error}</p>}
    <VoiceButton target={{kind:'ops'}} label="아젠투지" hideTrigger openOnEvent initialOpen={panel}/>
    <AgentsToZVoiceDock transport={localVoiceTransport} deviceName={context.deviceName} onOpenOpsWorkroom={context.opsAvailable?()=>action('ops'):undefined} opsDevices={context.devices} onOpenDeviceWorkroom={key=>action('device',key)} onAskAllOps={context.devices.length?()=>action('ask-all'):undefined}
      onOpenRooms={()=>void openAgentstozRoomsWindow('all').catch(e=>setError(String(e)))}
      onOpenCeoProfile={()=>void openAgentstozRoomsWindow(ROOM_CEO).catch(e=>setError(String(e)))}
      notifications={<AutomaticSaveNotice placement="dock" onOpenOpsMemoryReview={()=>invoke<void>('voice_dock_action',{kind:'ops-memory-review',key:null})}/>} localSessions localBeeper phonePrototype={mac&&String(import.meta.env?.DEV)==='true'} phonePilot={phonePilot}/>
    <DeviceNotifyCards placement="popout"/>
  </div></main>;
}
