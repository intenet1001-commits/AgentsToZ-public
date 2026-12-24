import {invoke} from '@tauri-apps/api/core';
import {useEffect,useRef,useState} from 'react';
import {terminalLocalRequest} from './aiTerminalClient';
import {HELPDESK_PATH,isMacHelpdeskSurface} from './helpdeskKnowledge';
import {isTauri} from './lib/env';
import {deviceSyncCopy,fillDeviceSync,type Lang} from './i18n';
import {DeviceSyncStart} from './DeviceSyncStart';
import {
  DEVICE_SYNC_ANNOUNCED_JOB_KEY,deviceSyncCloudSnapshot,deviceSyncHubActions,deviceSyncHubState,deviceSyncJobToAnnounce,deviceSyncPortalSnapshot,
  type DeviceSyncAction,type DeviceSyncActionId,type DeviceSyncAdvancedId,type DeviceSyncCloudSnapshot,type DeviceSyncHubState,
  type DeviceSyncPortalSnapshot,type DeviceSyncReading,type DeviceSyncSurface,
} from './deviceSyncHubState';

export type DeviceSyncSetupPage='choose'|'portal';
/** The two DeviceBackupPanel tabs the hub opens (Contract 2 `initialTab`). */
export type DeviceSyncBackupTab='return'|'restore'|'github-sync'|'backup';

/** Performance marks for the hub (PLAN S2): open → first non-「확인 중」 status, measured between them. */
export const DEVICE_SYNC_HUB_MARKS={open:'atz.sync-hub.open',ready:'atz.sync-hub.ready',measure:'atz.sync-hub.open-to-ready'} as const;
const mark=(name:string)=>{try{globalThis.performance?.mark(name);}catch{/* marks are diagnostics only */}};
const measureReady=()=>{try{globalThis.performance?.measure(DEVICE_SYNC_HUB_MARKS.measure,DEVICE_SYNC_HUB_MARKS.open,DEVICE_SYNC_HUB_MARKS.ready);}catch{/* diagnostics only */}};

/**
 * This computer's saved connection, read locally the way the app's startup load reads it: the app's own file in the
 * desktop app, the local sidecar in the local web page. (The deployed web shows only 「일반」, so the hub never runs there.)
 */
async function readLocalPortal():Promise<unknown>{
  if(isTauri())return invoke('load_portal');
  const response=await fetch('/api/portal',{cache:'no-store'});
  if(!response.ok)throw Error(`portal.json ${response.status}`);
  return response.json();
}
/** The automatic setup record (`cloud-status`): a file read in the sidecar, never a Supabase call. */
async function readLocalCloud():Promise<unknown>{return (await terminalLocalRequest(HELPDESK_PATH,{operation:'cloud-status'}))?.setup;}
const readAnnounced=()=>{try{return localStorage.getItem(DEVICE_SYNC_ANNOUNCED_JOB_KEY);}catch{return null;}};
const writeAnnounced=(id:string)=>{try{localStorage.setItem(DEVICE_SYNC_ANNOUNCED_JOB_KEY,id);}catch{/* the app handler is idempotent */}};

const primaryClass='min-h-11 rounded-xl border border-transparent bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50';
const secondaryClass='min-h-11 rounded-xl border border-[var(--line)] px-4 py-2 text-sm disabled:opacity-50';

/**
 * 앱 설정 → 「기기·동기화」 (Phase A, 2026-12-18). One status line from local state and at most a few plain buttons; the
 * install board, the manual wizard and the web portal sit in a closed 「고급」. Keeps the old section's root testid
 * `app-data-connection`.
 */
export function DeviceSyncHub({language,surface,onOpenBoard,onOpenSetup,onOpenDeviceBackup,onConnected,readPortal=readLocalPortal,readCloud=readLocalCloud}:{
  language:Lang;
  /** Tests only; the app decides by the same check as the helpdesk. */
  surface?:DeviceSyncSurface;
  /** 「고급 → 설치·연결 현황판」: the setup wizard's install and connection board (the old 「데이터 동기화」 button). */
  onOpenBoard?:()=>void;
  /** The existing setup wizard: `choose` for 「직접 설정」 and the non-Mac 「동기화 시작」, `portal` for 「개인 웹 포털」. */
  onOpenSetup?:(page:DeviceSyncSetupPage)=>void;
  onOpenDeviceBackup?:(tab:DeviceSyncBackupTab)=>void;
  /** A connection finished: the app refreshes this computer's saved connection and starts sync without a restart. */
  onConnected?:()=>void;
  readPortal?:()=>Promise<unknown>;readCloud?:()=>Promise<unknown>;
}){
  const copy=deviceSyncCopy(language);
  const where:DeviceSyncSurface=surface??(isMacHelpdeskSurface(isTauri(),typeof navigator==='undefined'?'':navigator.platform)?'mac-app':'other');
  const [portal,setPortal]=useState<DeviceSyncReading<DeviceSyncPortalSnapshot>>({state:'loading'});
  const [cloud,setCloud]=useState<DeviceSyncReading<DeviceSyncCloudSnapshot|null>>(where==='mac-app'?{state:'loading'}:{state:'ready',value:null});
  const [view,setView]=useState<'hub'|'start'|'add'>('hub');
  const [reload,setReload]=useState(0);
  const readers=useRef({readPortal,readCloud});readers.current={readPortal,readCloud};
  const connected=useRef(onConnected);connected.current=onConnected;
  const readyMarked=useRef(false),advanced=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{mark(DEVICE_SYNC_HUB_MARKS.open);},[]);
  useEffect(()=>{
    let current=true;
    setPortal({state:'loading'});setCloud(where==='mac-app'?{state:'loading'}:{state:'ready',value:null});
    void readers.current.readPortal().then(value=>{if(current)setPortal({state:'ready',value:deviceSyncPortalSnapshot(value)});})
      .catch(()=>{if(current)setPortal({state:'failed'});});
    if(where==='mac-app')void readers.current.readCloud().then(value=>{
      if(!current)return;
      const snapshot=deviceSyncCloudSnapshot(value);
      setCloud(snapshot?{state:'ready',value:snapshot}:{state:'failed'});
      // A connection that finished while settings were closed still starts sync now (once per finished setup).
      const announce=deviceSyncJobToAnnounce(snapshot,readAnnounced());
      if(announce){writeAnnounced(announce);connected.current?.();}
    }).catch(()=>{if(current)setCloud({state:'failed'});});
    return()=>{current=false;};
  },[reload,where]);
  const state:DeviceSyncHubState=deviceSyncHubState({surface:where,portal,cloud});
  useEffect(()=>{
    if(state.kind==='checking'||readyMarked.current)return;
    readyMarked.current=true;mark(DEVICE_SYNC_HUB_MARKS.ready);measureReady();
  },[state.kind]);
  const actions=deviceSyncHubActions(state,where);
  const available=(action:DeviceSyncAction)=>action.target==='setup-choose'?!!onOpenSetup
    :action.target==='backup-restore'||action.target==='backup-return'?!!onOpenDeviceBackup:true;
  function run(action:DeviceSyncAction){
    switch(action.target){
      case 'start-flow':setView('start');break;
      case 'setup-choose':onOpenSetup?.('choose');break;
      case 'backup-restore':onOpenDeviceBackup?.('restore');break;
      case 'backup-return':onOpenDeviceBackup?.('return');break;
      case 'add-computer-card':setView(current=>current==='add'?'hub':'add');break;
      case 'recheck':setReload(v=>v+1);break;
    }
  }
  const label:Record<DeviceSyncActionId,string>={start:copy.start,'move-in':copy.moveIn,'add-computer':copy.addComputer,'move-out':copy.moveOut,resume:copy.resume,'view-progress':copy.viewProgress,recheck:copy.recheck};
  const help:Partial<Record<DeviceSyncActionId,string>>={start:copy.startHelp,'move-in':copy.moveInHelp,'move-out':copy.moveOutHelp};
  const status=state.kind==='checking'?copy.checking:state.kind==='unknown'?copy.unknown:state.kind==='not-connected'?copy.notConnected
    :state.kind==='connecting'?copy.connecting:state.kind==='unfinished'?copy.unfinished
    :state.deviceName?fillDeviceSync(copy.connected,{name:state.deviceName}):copy.connectedUnnamed;
  const statusHelp=state.kind==='not-connected'?copy.notConnectedHelp:state.kind==='connected'?copy.connectedHelp:'';
  const advancedEntries:{id:DeviceSyncAdvancedId;label:string;help:string;open?:()=>void}[]=[
    {id:'board',label:copy.board,help:copy.boardHelp,open:onOpenBoard},
    {id:'manual-setup',label:copy.manualSetup,help:copy.manualSetupAdvanced,open:onOpenSetup?()=>onOpenSetup('choose'):undefined},
    {id:'web-portal',label:copy.webPortal,help:copy.webPortalHelp,open:onOpenSetup?()=>onOpenSetup('portal'):undefined},
  ];
  const shownAdvanced=advancedEntries.filter(entry=>actions.advanced.includes(entry.id)&&entry.open);
  return <section aria-label={copy.title} data-testid="app-data-connection" className="mt-4 space-y-4 rounded-2xl border border-[var(--line)] p-5">
    <div>
      <h3 className="font-semibold">{copy.title}</h3>
      <p role="status" data-testid="device-sync-status" data-state={state.kind} className="mt-2 text-sm font-semibold leading-6">{status}</p>
      {statusHelp&&<p className="mt-1 text-xs leading-5 text-[var(--ink-3)]">{statusHelp}</p>}
    </div>
    {view==='start'
      ?<DeviceSyncStart language={language} onClose={()=>{setView('hub');setReload(v=>v+1);}}
        onOpenAdvanced={()=>{setView('hub');if(advanced.current){advanced.current.open=true;advanced.current.scrollIntoView?.({block:'nearest'});}}}
        onConnected={jobId=>{writeAnnounced(jobId);connected.current?.();setView('hub');setReload(v=>v+1);}}/>
      :actions.main.some(available)&&<div className="flex flex-wrap gap-3">
        {actions.main.filter(available).map(action=><div key={action.id} className="min-w-0 max-w-full">
          <button type="button" data-testid={'device-sync-'+action.id} aria-expanded={action.target==='add-computer-card'?view==='add':undefined}
            className={action.primary?primaryClass:secondaryClass} onClick={()=>run(action)}>{label[action.id]}</button>
          {help[action.id]&&<p className="mt-1 text-xs leading-5 text-[var(--ink-3)]">{help[action.id]}</p>}
        </div>)}
      </div>}
    {view==='add'&&state.kind==='connected'&&<div data-testid="device-sync-add-card" className="space-y-2 rounded-xl border border-[var(--accent-line)] p-4">
      <h4 className="text-sm font-semibold">{copy.addTitle}</h4>
      <ol className="list-decimal space-y-1 pl-5 text-sm leading-6">
        <li>{copy.addStep1}</li><li>{copy.addStep2}</li><li>{copy.addStep3}</li><li>{copy.addStep4}</li>
      </ol>
      <p className="text-sm">{copy.addDone}</p>
      <button type="button" className={secondaryClass} onClick={()=>setView('hub')}>{copy.close}</button>
    </div>}
    {view==='hub'&&onOpenDeviceBackup&&<div className="flex flex-wrap gap-2 border-t border-[var(--line)] pt-3">
      <button type="button" className={secondaryClass} data-testid="device-sync-github-push" onClick={()=>onOpenDeviceBackup('github-sync')}>{copy.githubCommitSync}</button>
      <button type="button" className={secondaryClass} data-testid="device-sync-encrypted-backup" onClick={()=>onOpenDeviceBackup('backup')}>{copy.encryptedBackup}</button>
    </div>}
    {shownAdvanced.length>0&&<details ref={advanced} data-testid="device-sync-advanced" className="border-t border-[var(--line)] pt-3">
      <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">{copy.advanced}</summary>
      <p className="text-xs leading-5 text-[var(--ink-3)]">{copy.advancedHelp}</p>
      <div className="mt-3 space-y-3">
        {shownAdvanced.map(entry=><div key={entry.id}>
          <button type="button" data-testid={'device-sync-advanced-'+entry.id} className={secondaryClass} onClick={entry.open}>{entry.label}</button>
          <p className="mt-1 text-xs leading-5 text-[var(--ink-3)]">{entry.help}</p>
        </div>)}
      </div>
    </details>}
  </section>;
}
