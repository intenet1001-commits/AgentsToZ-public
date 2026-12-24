/**
 * The 「찾기」 palette's session source (desktop plan #3 integration, 2026-12-06) — `extensions.sessions`.
 *
 * - Draws at once from the 대화 세션 tab's snapshot mirror (B0); another Mac's list comes only from there — the palette
 *   never asks another device (docs/claude/workroom.md 「팔레트는 이것만 읽고 기기에 묻지 않는다」).
 * - On open, when the mirror has no list of this Mac or it is older than 15 s, it reads this Mac once with the
 *   directory's own loader (src/sessionDirectoryLoader.ts, loaded on demand so the main bundle stays small).
 * - This Mac's saved conversations are read only when the 「세션」 tab is shown or at least two characters are typed —
 *   the 「저장된 대화」 panel's 15-second first page first.
 * - Enter asks the directory to open the row (`requestWorkroomSessionOpen`) and shows the 대화 세션 tab; the directory
 *   re-reads that device and checks its owner before anything opens.
 */
import {useCallback,useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import type {PaletteSessionItem,PaletteSessionSource,PaletteTab} from './commandPaletteModel';
import {createPaletteSessionKeys,mergePaletteSnapshots,paletteNeedsLocalRead,paletteSessionNotes,paletteSessionView,type PaletteSessionOpenTarget,type PaletteSessionView} from './commandPaletteSessions';
import {readSessionDirectorySnapshots,sessionDirectorySnapshotAge,subscribeSessionDirectorySnapshots} from './sessionDirectorySnapshotCache';
import {requestWorkroomSessionOpen} from './workroomSessionOpenRequest';
import type {SessionDirectorySnapshot} from './workroomSessionDirectoryModel';
import type {WorkroomMentionProject} from './workroomProjectMention';
import type {WorkroomActivityView} from './workroomActivityProtocol';
import type {WorkroomConversation} from './workroomConversationProtocol';

export interface CommandPaletteSessionsOptions {
  /** The palette is on screen. */
  open:boolean;
  /** False where there is no local API (the deployed web): no 「세션」 tab at all. */
  enabled:boolean;
  projects:readonly WorkroomMentionProject[];
  opsTargetId?:string|null;
  deviceName?:string;
  activity?:ReadonlyMap<string,WorkroomActivityView>;
  localLabel:string;
  /** Other community devices this Mac knows of: the 「대화 세션 탭을 열면」 hint is only for them. */
  peerCount?:number;
  /** After a row was handed to the directory: show the 대화 세션 tab. */
  onOpened:()=>void;
}

type History={state:'idle'|'loading'|'loaded'|'failed';records:readonly WorkroomConversation[]|null};
const IDLE_HISTORY:History={state:'idle',records:null};
const CLOSED_VIEW:PaletteSessionView={items:[],targets:new Map()};
const CLOSED_NOTES:string[]=[];
const NO_SUBSCRIPTION=()=>()=>{};

export function useCommandPaletteSessions(options:CommandPaletteSessionsOptions):PaletteSessionSource|undefined{
  const {open,enabled}=options;
  // This runs in App on every render: while the palette is closed it neither listens to the mirror nor builds rows, so a
  // directory publish (several per 15 s poll) does not re-render the whole App for a list nobody sees (review F8).
  const active=open&&enabled;
  const mirror=useSyncExternalStore(active?subscribeSessionDirectorySnapshots:NO_SUBSCRIPTION,readSessionDirectorySnapshots,readSessionDirectorySnapshots);
  const [own,setOwn]=useState<SessionDirectorySnapshot|null>(null);
  const [refreshing,setRefreshing]=useState(false);
  const [history,setHistory]=useState<History>(IDLE_HISTORY);
  // One palette session: a new open starts over; a close only stops late answers (a row run after closing still opens).
  const generation=useRef(0);
  // For this window's life: a key always names the same row, so a pinned highlight never lands on another session.
  const [keyOf]=useState(createPaletteSessionKeys);
  const optionsRef=useRef(options);optionsRef.current=options;
  const historyAsked=useRef(false);

  useEffect(()=>{
    if(!open||!enabled)return;
    const current=++generation.current;
    historyAsked.current=false;
    setOwn(null);setHistory(IDLE_HISTORY);setRefreshing(false);
    if(!paletteNeedsLocalRead(readSessionDirectorySnapshots().snapshots,Date.now()))return;
    setRefreshing(true);
    void (async()=>{
      const {createSessionDirectoryLoader,createSessionDirectoryRequesters,localSessionDirectoryDevice}=await import('./sessionDirectoryLoader');
      const {projects,opsTargetId,deviceName}=optionsRef.current;
      const device=localSessionDirectoryDevice(deviceName);
      try{
        const load=createSessionDirectoryLoader({projects:()=>[...optionsRef.current.projects],opsTargetId:()=>opsTargetId,requester:createSessionDirectoryRequesters(()=>[]).requester});
        const result=await load(device);
        if(generation.current===current)setOwn({device,...result,loading:false,error:'',observedAt:Date.now()});
      }catch(error){
        if(generation.current===current)setOwn({device,projects:[...projects],sessions:[],loading:false,error:error instanceof Error?error.message:String(error),observedAt:null});
      }
    })().catch(()=>{if(generation.current===current)setOwn(null);}).finally(()=>{if(generation.current===current)setRefreshing(false);});
    return()=>{generation.current++;};
  },[open,enabled]);

  const demand=useCallback(({tab,query}:{tab:PaletteTab;query:string})=>{
    if(historyAsked.current||!(tab==='sessions'||query.trim().length>=2))return;
    historyAsked.current=true;
    const current=generation.current;
    setHistory({state:'loading',records:null});
    void (async()=>{
      const [{cachedWorkroomConversationFirstPage,publishWorkroomConversationFirstPage},{requestWorkroomHistory},{WORKROOM_HISTORY_VERSION}]=await Promise.all([
        import('./WorkroomConversationPanel'),import('./workroomConversationClient'),import('./workroomConversationProtocol')]);
      let result=cachedWorkroomConversationFirstPage();
      if(!result){
        result=await requestWorkroomHistory({protocolVersion:WORKROOM_HISTORY_VERSION,operation:'list',archived:false});
        publishWorkroomConversationFirstPage(result);
      }
      if(!result.records)throw new Error('저장된 대화를 확인하지 못했습니다.');
      if(generation.current===current)setHistory({state:'loaded',records:result.records});
    })().catch(()=>{if(generation.current===current)setHistory({state:'failed',records:null});});
  },[]);

  const snapshots=useMemo(()=>mergePaletteSnapshots(mirror.snapshots,own),[mirror,own]);
  // The activity long-poll updates every few seconds; it changes nothing on screen while the palette is closed.
  const activity=active?options.activity:undefined;
  const view=useMemo(()=>active?paletteSessionView({snapshots,records:history.records,activity,localLabel:options.localLabel},keyOf):CLOSED_VIEW,
    [active,snapshots,history.records,activity,options.localLabel,keyOf]);
  const peerCount=options.peerCount??0;
  const notes=useMemo(()=>active?paletteSessionNotes({
    snapshots,refreshing,history:history.state,mirrorAge:sessionDirectorySnapshotAge(mirror),peerCount,
    localStale:!!own?.error&&snapshots.some(snapshot=>snapshot.device.local&&snapshot!==own),
  }):CLOSED_NOTES,[active,snapshots,refreshing,history.state,mirror,own,peerCount]);

  // CommandPalette closes before running a row. Resolve it against the view the person chose from.
  const activate=useCallback((item:PaletteSessionItem)=>{
    const target:PaletteSessionOpenTarget|undefined=view.targets.get(item.key);
    if(!target)return;
    requestWorkroomSessionOpen(target);
    optionsRef.current.onOpened();
  },[view]);

  return useMemo(()=>enabled?{items:view.items,notes,activate,demand}:undefined,[enabled,view.items,notes,activate,demand]);
}
