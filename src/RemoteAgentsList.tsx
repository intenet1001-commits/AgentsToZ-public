import {RemoteManagedIdentityCopy} from './RemoteManagedIdentityCopy';
import {RemoteCheckedTime, phoneCheckedAtWords} from './RemoteCheckedTime';
import {useCallback, useEffect, useRef, useState, type ReactNode} from 'react';
import {markRemoteColdStage} from './remoteColdStartMarks';
import {REMOTE_COLD_HINT_STANDS_MS, remoteColdHintStandsIn} from './remoteColdStart';
import {Activity, Asterisk, Check, Hexagon, Info, LoaderCircle, MoreHorizontal, RefreshCw, Sparkle, X} from 'lucide-react';
import type {MobileWorkspaceRequest, MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import type {TerminalSendOptions} from './remoteControlRelayController';
import type {AiTerminalAgent, AiTerminalRequest, AiTerminalResponse} from './aiTerminalProtocol';
import {AI_TERMINAL_AGENTS} from './aiTerminalProtocol';
import {commonMemoryUuid} from './commonMemoryCrypto';
import {SCREEN_LOCK_STALE_LIST} from './remoteControlScreenText';
import {workroomEffortUnsupported} from './workroomEffortView';
import {RemoteAgentScreen} from './RemoteAgentScreen';
import {isRemoteControlFeaturesUnknown} from './remoteControlRelayController';
import type {RemoteFeatureAvailability} from './remoteFeatureAvailability';
import {
  MOBILE_AGENTS_ACTION, MOBILE_AGENTS_PERMISSION, MOBILE_AGENTS_UPDATE_REQUIRED, MOBILE_AGENT_LABEL, MOBILE_AGENT_OPEN_ACTION,
  MOBILE_AGENT_OPEN_TEXT, MOBILE_AGENT_SURFACE_LABEL, mobileAgentStatusLabel, type MobileAgentOpenResult, type MobileAgentRow,
} from './mobileAgents';
import {
  overlayRemoteAgents, remoteAgentsCountsText, remoteAgentsGroupCounts, remoteAgentsHaveWorkrooms, remoteAgentsWorkroomCounts, remoteAgentUnread,
  type RemoteAgentsWorkroomCounts,
} from './remoteAgentsActivity';
import {useRemoteActivitySupport, useRemoteWorkroomActivity} from './useRemoteWorkroomActivity';
import {useHeldRowOrder} from './useHeldRowOrder';
import type {WorkroomActivityPresentation} from './workroomActivityView';
import {
  forgetRemoteAgentsListCache, pruneRemoteAgentsListCaches, readRemoteAgentsListCache, remoteAgentsSavedNote, savedRemoteAgentRows,
  writeRemoteAgentsListCache,
} from './remoteAgentsListCache';

/** How long ago, in a phone's few characters (Orca's right-hand column: 「2분」, 「4시간」, 「7일」). */
export function mobileAgentAge(seconds:number):string {
  if(seconds<60)return '방금';
  if(seconds<3600)return `${Math.floor(seconds/60)}분`;
  if(seconds<86_400)return `${Math.floor(seconds/3600)}시간`;
  return `${Math.floor(seconds/86_400)}일`;
}
const IDLE_SHOWN=6;
/** What an agent is, apart from its ref: another app's ref changes with every list. */
const agentKey=(r:MobileAgentRow)=>r.kind==='workroom'?r.ref:[r.projectId,r.agent,r.surface,r.title??''].join('\u0000');
/** `saved`: drawn from this phone's saved copy (src/remoteAgentsListCache.ts) — no titles, nothing to press — until a live list replaces it. */
type AgentsSnapshot={host:string;rows:MobileAgentRow[];at:number;saved?:boolean};
/** The last list per Mac for this page's life: leaving 홈 and coming back shows it at once while a fresh read runs. */
const lastLists=new Map<string,AgentsSnapshot>();
const agentsStorage=():Storage|null=>{try{return globalThis.localStorage??null;}catch{return null;}};
/** How often the list reads again on its own (and how long a list read for it at the open stands in for its first read). */
const AGENTS_REREAD_MS=REMOTE_COLD_HINT_STANDS_MS;
/** S5 (src/remoteColdStart.ts): when the open's saved-anchor read last answered for each Mac and the id it named, and who shows it. */
const hintedAt=new Map<string,{at:number;anchor:string}>();
const hintListeners=new Map<string,Set<(next:AgentsSnapshot)=>void>>();
/**
 * The open's saved-anchor read answered (src/remote-control-portal-main.tsx `connectHost`): a live list like any other —
 * kept for this page, saved like the list's own reads, shown at once. The list's own first read then waits for its
 * 20 s turn instead of asking the same thing again right after page 0. A refused or failed hint never comes here.
 */
export function offerRemoteAgentsHint(host:string,rows:MobileAgentRow[],anchor:string):void {
  if(!host)return;
  const next:AgentsSnapshot={host,rows,at:Date.now()};
  lastLists.set(host,next);hintedAt.set(host,{at:next.at,anchor});
  writeRemoteAgentsListCache(agentsStorage(),host,rows,next.at);
  hintListeners.get(host)?.forEach(listener=>listener(next));
}
/** A cold open: the last list this Mac gave this phone, marked as saved. An empty one is not worth showing over the progress line. */
let savedListsPruned=false;
function savedSnapshot(host:string):AgentsSnapshot|null {
  const storage=agentsStorage(),now=Date.now();
  // Once per page: lists past their day are deleted, not only left unread — also for a Mac this phone no longer opens.
  if(!savedListsPruned){savedListsPruned=true;pruneRemoteAgentsListCaches(storage,now);}
  const saved=readRemoteAgentsListCache(storage,host,now);
  return saved&&saved.agents.length?{host,rows:savedRemoteAgentRows(saved),at:saved.savedAt,saved:true}:null;
}
/** 「지우기」 hides what was done up to that moment, on this phone only (a convenience, never shared or sent to the Mac). */
const clearedKey=(host:string)=>`agentstoz.agents.cleared.${host}`;
function readCleared(host:string):number {
  try{const value=Number(localStorage.getItem(clearedKey(host)));return Number.isFinite(value)&&value>0?value:0;}catch{return 0;}
}
function writeCleared(host:string,at:number){try{localStorage.setItem(clearedKey(host),String(at));}catch{/* private window: kept for this view only */}}
/** The list's help paragraph is shown until it is closed or the first agent is opened (uxp-pb, 2026-12-01); after that the
 *  ⓘ beside 「에이전트」 shows it again. This phone only — a convenience, never sent to the Mac. */
export const AGENTS_NOTE_DISMISSED_KEY='agentstoz.agents.noteDismissed.v1';
function readNoteDismissed():boolean{try{return localStorage.getItem(AGENTS_NOTE_DISMISSED_KEY)==='1';}catch{return false;}}
function writeNoteDismissed(){try{localStorage.setItem(AGENTS_NOTE_DISMISSED_KEY,'1');}catch{/* private window: dismissed for this view only */}}
/** 「안 읽음만」 (2026-12-07): this phone only, default off. It hides rows; it never acknowledges or clears anything. */
export const AGENTS_UNREAD_ONLY_KEY='agentstoz.agents.unreadOnly.v1';
function readUnreadOnly():boolean{try{return localStorage.getItem(AGENTS_UNREAD_ONLY_KEY)==='1';}catch{return false;}}
function writeUnreadOnly(on:boolean){try{if(on)localStorage.setItem(AGENTS_UNREAD_ONLY_KEY,'1');else localStorage.removeItem(AGENTS_UNREAD_ONLY_KEY);}catch{/* private window: for this view only */}}
/** The selected Mac's Workroom states for 「연결한 Mac」: counted from this list's overlay, with when they were read. */
export interface RemoteAgentsMacStates extends RemoteAgentsWorkroomCounts {readAt:number|null;failed:boolean}
/** A row this Mac's list says waits for the person (응답 필요 / 답 필요): Home's 「기다리는 작업」 lists it first. Built
 *  from the list already read — no read of its own. */
export interface RemoteAgentWaitingRow {ref:string;kind:MobileAgentRow['kind'];projectId:string;project:string;agent:MobileAgentRow['agent'];title:string|null;label:string;
  /** 「프로젝트 · Claude」, as the list's own row reads. */
  name:string}
function AgentMark({agent}:{agent:MobileAgentRow['agent']}) {
  if(agent==='claude')return <Asterisk className="workspace-agents__mark" data-agent="claude" aria-hidden="true"/>;
  if(agent==='codex')return <Hexagon className="workspace-agents__mark" data-agent="codex" aria-hidden="true"/>;
  return <Sparkle className="workspace-agents__mark" aria-hidden="true"/>;
}
function StateMark({row,shown}:{row:MobileAgentRow;shown?:WorkroomActivityPresentation}) {
  // A Workroom row with the Mac's terminal-activity-v1 state: the feed's shapes (spinner · check · mark · ring).
  if(shown){
    if(shown.tone==='working')return <LoaderCircle className="workspace-agents__state workspace-agents__spin" data-tone={shown.tone} aria-hidden="true"/>;
    if(shown.tone==='finished')return <Check className="workspace-agents__state" data-tone={shown.tone} aria-hidden="true"/>;
    if(shown.tone==='needs-answer'||shown.tone==='stopped')return <Activity className="workspace-agents__state" data-tone={shown.tone} aria-hidden="true"/>;
    return <span className="workspace-agents__dot" data-kind={row.kind} data-tone={shown.tone} aria-hidden="true"/>;
  }
  if(row.kind==='workroom'&&row.state==='working')return <LoaderCircle className="workspace-agents__state workspace-agents__spin" aria-hidden="true"/>;
  if(row.state!=='idle')return <Activity className="workspace-agents__state" aria-hidden="true"/>;
  return <span className="workspace-agents__dot" data-kind={row.kind} aria-hidden="true"/>;
}
/** One press of another app's agent. The requestId is kept until the Mac answers, so 「결과 다시 확인」 asks for the same
 *  receipt and the Mac never switches windows twice for one press. */
type Opening = {ref:string; requestId:string; phase:'sending'|'uncertain'|'done'; text:string};
const olderMac=(cause:unknown)=>{
  const message=cause instanceof Error?cause.message:'';
  return workroomEffortUnsupported(cause)||message===MOBILE_AGENTS_UPDATE_REQUIRED||message==='연결한 Mac 앱을 업데이트하세요.';
};

/** 「에이전트」 (2026-11-21): every AI working on the selected Mac in one list, like Orca Mobile's Agents screen. A Workroom
 *  continues on the phone; any other agent is brought forward on the Mac and AgentsToZ Viewer opens on it. A Mac that does
 *  not know this list gets the older Workroom and recent-AI feeds (`fallback`). */
export function RemoteAgentsList({host,hostName,online,locked=false,ready,support='ready',projects,transport,terminalTransport,onOpenWorkroom,onOpenViewer,onOpenScreen,fallback,onWaiting,onFirstRead,onStates}:{
  host:string;hostName:string;online:boolean;
  /**
   * The selected Mac is a Screen-registered one waiting for Face ID: a list kept on screen says so in the lock's words
   * (`SCREEN_LOCK_STALE_LIST`), never 「연결이 끊겼습니다」 — a locked Workroom is not a broken Mac (iPhone 13, build 4194).
   */
  locked?:boolean;
  /** The first project page is in: the Mac answers for every project whichever one is named, so one is enough. */
  ready:boolean;
  /** The Mac's workspace feature (`workspace-v1`): asked only once known; 「update-required」 shows the older feeds. */
  support?:RemoteFeatureAvailability;
  projects:readonly {controlId:string;name:string}[];
  transport:(request:MobileWorkspaceRequest,options?:TerminalSendOptions)=>Promise<MobileWorkspaceResult>;
  /** The selected Mac's terminal requests: the Workroom rows' states (terminal-activity-v1) are read through it. Absent: the
   *  rows keep the list's own states. Only the person's own selected Mac — never a community device. */
  terminalTransport?:(request:AiTerminalRequest)=>Promise<AiTerminalResponse>;
  /** `answer`: the row read 「응답 필요」 from the Mac's states — the Workroom then lands on the answer keys (page-only). */
  onOpenWorkroom:(entry:{targetId:string;sessionId:string;agent?:AiTerminalAgent;answer?:boolean})=>void;
  onOpenViewer?:(fingerprint:string)=>void;onOpenScreen?:()=>void;fallback:ReactNode;
  /** This Mac's rows that wait for an answer, each time that set changes (Home's 「기다리는 작업」). */
  onWaiting?:(host:string,rows:readonly RemoteAgentWaitingRow[])=>void;
  /** Once per host: this list's first read settled — answered, refused or failed (src/remoteColdStart.ts step 3). */
  onFirstRead?:(host:string)=>void;
  /** This Mac's Workroom counts from the overlay each time they change (Home's 「연결한 Mac」 badge); null without an overlay. */
  onStates?:(host:string,states:RemoteAgentsMacStates|null)=>void;
}) {
  const [snapshot,setSnapshot]=useState<AgentsSnapshot|null>(()=>lastLists.get(host)??savedSnapshot(host));
  const [unsupported,setUnsupported]=useState(false);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [opening,setOpening]=useState<Opening|null>(null);
  const openInFlight=useRef(false);
  const [allIdle,setAllIdle]=useState(false);
  const [cleared,setCleared]=useState(()=>readCleared(host));
  const [noteDismissed,setNoteDismissed]=useState(readNoteDismissed);
  const [noteShown,setNoteShown]=useState(false);
  const [unreadOnlyOn,setUnreadOnlyOn]=useState(readUnreadOnly);
  const chooseUnreadOnly=(on:boolean)=>{writeUnreadOnly(on);setUnreadOnlyOn(on);};
  const dismissNote=()=>{writeNoteDismissed();setNoteDismissed(true);setNoteShown(false);};
  /** The row whose ⋯ is open (its 세션 ID 복사 shows under it). */
  const [menuFor,setMenuFor]=useState('');
  // 「에이전트 화면」 (P1): the agent shown over the whole screen, by ref and by what it is (a new list mints new refs for
  // other apps' agents; the view follows the same agent when it is still listed). `false` once this Mac refused the action.
  const [viewing,setViewing]=useState<{ref:string;key:string}|null>(null);
  const [screenSupported,setScreenSupported]=useState(true);
  const viewingRef=useRef(false);viewingRef.current=!!viewing;
  const knownRef=useRef(false);
  const transportRef=useRef(transport);transportRef.current=transport;
  const sequence=useRef(0),inFlight=useRef(false),live=useRef(false);
  const known=support==='ready';knownRef.current=known;
  live.current=online&&ready;
  // The phone cannot tell which projects it holds; the Mac answers for all of them whichever one is named.
  const anchor=projects[0]?.controlId??'';
  const anchorRef=useRef(anchor);anchorRef.current=anchor;
  const projectsRef=useRef(projects);projectsRef.current=projects;
  const onFirstReadRef=useRef(onFirstRead);onFirstReadRef.current=onFirstRead;
  const firstReadFor=useRef('');
  const firstRead=(of:string)=>{if(firstReadFor.current===of)return;firstReadFor.current=of;onFirstReadRef.current?.(of);};
  const readRef=useRef<(pressed?:boolean)=>void>(()=>{});
  readRef.current=(pressed=false)=>{
    const target=anchorRef.current;
    // While one agent is shown, the list does not poll (a new list would replace the ref being read); the view asks for a
    // pressed read when its ref went stale.
    if(!host||!target||!online||!ready||!knownRef.current||inFlight.current||openInFlight.current||unsupported||(!pressed&&(document.hidden||viewingRef.current)))return;
    const request=++sequence.current;inFlight.current=true;setBusy(true);
    Promise.resolve().then(()=>transportRef.current({operation:'workspace',requestId:commonMemoryUuid(),targetId:target,workspace:{action:MOBILE_AGENTS_ACTION}},pressed?{pressed:true}:undefined))
      .then(result=>{
        firstRead(host);
        if(result.action!==MOBILE_AGENTS_ACTION||!result.agents)throw Error();
        if(sequence.current===request){const next={host,rows:result.agents.rows,at:Date.now()};lastLists.set(host,next);writeRemoteAgentsListCache(agentsStorage(),host,next.rows,next.at);setSnapshot(next);setError('');}
      })
      .catch(cause=>{
        // The Mac's features are not known yet (a renewed session): nothing was sent. The read runs again once they are.
        if(isRemoteControlFeaturesUnknown(cause))return;
        firstRead(host);
        if(sequence.current!==request)return;
        // A Mac without this list shows the older feeds; a saved copy of the list has nothing left to stand for.
        if(olderMac(cause)){forgetRemoteAgentsListCache(agentsStorage(),host);setUnsupported(true);return;}
        const message=cause instanceof Error?cause.message:'';
        // A phone that no longer holds any project keeps nothing it saw before — in this page or in its storage.
        if(message===MOBILE_AGENTS_PERMISSION){lastLists.delete(host);forgetRemoteAgentsListCache(agentsStorage(),host);setSnapshot(null);}
        setError(message===MOBILE_AGENTS_PERMISSION?message:'에이전트 목록을 확인하지 못했습니다.');
      })
      .finally(()=>{if(sequence.current===request){inFlight.current=false;setBusy(false);}});
  };
  useEffect(()=>{
    if(!host)return;
    const listener=(next:AgentsSnapshot)=>{setSnapshot(next);setError('');};
    let listeners=hintListeners.get(host);
    if(!listeners)hintListeners.set(host,listeners=new Set());
    listeners.add(listener);
    return()=>{listeners.delete(listener);};
  },[host]);
  useEffect(()=>{
    sequence.current++;inFlight.current=false;setBusy(false);setError('');
    // The open's saved-anchor read already brought this Mac's list: the 20 s reread takes it from here. Only while its id is
    // still a live project's — a renewed session (new ids) reads at once, as before S5.
    if(host&&online&&ready&&known&&!remoteColdHintStandsIn(hintedAt.get(host),projectsRef.current,Date.now()))readRef.current();
    const onVisible=()=>{if(document.visibilityState==='visible')readRef.current();};
    document.addEventListener('visibilitychange',onVisible);
    const timer=setInterval(()=>readRef.current(),AGENTS_REREAD_MS);
    return()=>{sequence.current++;inFlight.current=false;clearInterval(timer);document.removeEventListener('visibilitychange',onVisible);};
  },[host,online,ready,known,anchor]);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;sequence.current++;};},[]);
  // The agent shown is no longer listed (ended, or the list was cleared): back to the list.
  useEffect(()=>{if(viewing&&snapshot&&!snapshot.rows.some(r=>r.ref===viewing.ref||agentKey(r)===viewing.key)){setViewing(null);}},[viewing,snapshot]);
  // The Workroom rows' states (terminal-activity-v1, 2026-11-30): the same snapshot, budget and phone-only acknowledgment as
  // the home Workroom feed, laid over the list — nothing is added to `agents.list`. Asked only when a live list holds a
  // Workroom; a Mac without the feature (or a saved list) reads exactly as before, with no activity request.
  const terminalRef=useRef(terminalTransport);terminalRef.current=terminalTransport;
  const terminalRequest=useCallback((request:Omit<AiTerminalRequest,'requestId'>)=>{
    const send=terminalRef.current;
    // A transport that throws before it returns a promise (no controller selected) reads as a rejection, so a look's
    // in-flight flag is released and nothing escapes a timer or an effect.
    return send?Promise.resolve().then(()=>send({...request,requestId:commonMemoryUuid()} as AiTerminalRequest)):Promise.reject(Error('터미널 연결이 없습니다.'));
  },[]);
  const liveRows=snapshot?.host===host&&!snapshot.saved?snapshot.rows:null;
  const workrooms=!!liveRows&&remoteAgentsHaveWorkrooms(liveRows);
  const reachable=!!terminalTransport&&online&&ready&&known&&!unsupported;
  const activitySupported=useRemoteActivitySupport({enabled:reachable&&workrooms,host,request:terminalRequest});
  const activity=useRemoteWorkroomActivity({enabled:reachable&&activitySupported===true,looking:workrooms&&!viewing,host,request:terminalRequest});
  const overlay=liveRows?overlayRemoteAgents(liveRows,activity.entries,activity.acks):null;
  // 「안 읽음만」 applies to a live list only: a saved cold list has no states to trust and nothing to open.
  const unreadOnly=unreadOnlyOn&&!!liveRows;
  const allActive=overlay?overlay.active:(snapshot?.host===host?snapshot.rows:[]).filter(r=>r.state!=='idle');
  // A finger on the 활동 중 list keeps its rows where they are (a 5 s look must not move the row it aims at). The filter
  // comes first, so the held order is of the rows on screen.
  const listedActive=unreadOnly?allActive.filter(r=>remoteAgentUnread(r,overlay?.presentation)):allActive;
  const heldActive=useHeldRowOrder(listedActive.map(row=>({id:row.ref,row})));
  // A Workroom the snapshot says has ended since the list was read is left out of the list; read the list again (once per
  // set of ended rows — the 20 s poll covers a read that could not start now) so the Mac's own list drops it.
  const endedKey=overlay?overlay.ended.join('\n'):'';
  const rereadFor=useRef('');
  useEffect(()=>{if(!endedKey||rereadFor.current===endedKey)return;rereadFor.current=endedKey;readRef.current();},[endedKey]);
  // Home's 「기다리는 작업」: the live rows that wait for an answer (never a saved copy — it names nothing to open).
  const waitingRows:RemoteAgentWaitingRow[]=(overlay?overlay.active:liveRows??[]).filter(r=>{
    const shown=overlay?.presentation.get(r.ref);
    return shown?shown.group==='needs-answer':r.state==='needs-answer';
  }).map(r=>({ref:r.ref,kind:r.kind,projectId:r.projectId,project:r.project,agent:r.agent,title:r.title??null,label:overlay?.presentation.get(r.ref)?.label??'답 필요',name:`${r.project} · ${MOBILE_AGENT_LABEL[r.agent]}`}));
  const waitingKey=unsupported||support==='update-required'?'':JSON.stringify(waitingRows);
  const onWaitingRef=useRef(onWaiting);onWaitingRef.current=onWaiting;
  useEffect(()=>{onWaitingRef.current?.(host,waitingKey?JSON.parse(waitingKey) as RemoteAgentWaitingRow[]:[]);},[host,waitingKey]);
  useEffect(()=>()=>{onWaitingRef.current?.(host,[]);},[host]);
  // Home's 「연결한 Mac」 (2026-12-07): this Mac's Workroom counts, from the overlay only — lifted by a string, like 「기다리는 작업」.
  const workroomCounts=unsupported||support==='update-required'?null:remoteAgentsWorkroomCounts(overlay);
  const statesKey=workroomCounts?JSON.stringify({...workroomCounts,readAt:activity.at??null,failed:!!activity.failed}):'';
  const onStatesRef=useRef(onStates);onStatesRef.current=onStates;
  useEffect(()=>{onStatesRef.current?.(host,statesKey?JSON.parse(statesKey) as RemoteAgentsMacStates:null);},[host,statesKey]);
  useEffect(()=>()=>{onStatesRef.current?.(host,null);},[host]);
  // Measurement only (src/remoteColdStartMarks.ts): when this list first showed saved rows, live rows, and a row that can be pressed.
  const coldSnapshot=snapshot?.host===host&&snapshot.rows.length?snapshot:null;
  const coldStage=!coldSnapshot||unsupported||support==='update-required'?'':coldSnapshot.saved?'saved'
    :!online||!ready||opening?.phase==='sending'?'live':'tappable';
  useEffect(()=>{if(!coldStage)return;if(coldStage==='saved'){markRemoteColdStage('saved');return;}markRemoteColdStage('live');if(coldStage==='tappable')markRemoteColdStage('tappable');},[coldStage]);
  if(unsupported||support==='update-required')return <>{fallback}</>;
  if(!host)return null;

  const open=async(row:MobileAgentRow,retry?:Opening)=>{
    // A saved row names nothing on the Mac: it is never sent.
    if(snapshot?.saved||!online||!ready||openInFlight.current)return;
    if(row.kind==='workroom'){
      const agent=(AI_TERMINAL_AGENTS as readonly string[]).includes(row.agent)?row.agent as AiTerminalAgent:undefined;
      // This phone only: never sent to the Mac (a remote read is not the Mac's `seen`).
      activity.acknowledge({id:row.ref});
      const shown=overlay?.presentation.get(row.ref);
      const answer=shown?shown.group==='needs-answer':row.state==='needs-answer';
      onOpenWorkroom({targetId:row.projectId,sessionId:row.ref,...(agent?{agent}:{}),...(answer?{answer:true}:{})});
      return;
    }
    const press:Opening={ref:row.ref,requestId:retry?.ref===row.ref?retry.requestId:commonMemoryUuid(),phase:'sending',text:'Mac에서 이 에이전트를 앞으로 가져오는 중입니다…'};
    openInFlight.current=true;
    setOpening(press);
    let outcome:MobileAgentOpenResult|null=null,failure='';
    try {
      const response=await transportRef.current({operation:'workspace',requestId:press.requestId,targetId:row.projectId,workspace:{action:MOBILE_AGENT_OPEN_ACTION,agentRef:row.ref}},{pressed:true});
      if(response.action!==MOBILE_AGENT_OPEN_ACTION||!response.agentOpen)throw Error();
      outcome=response.agentOpen;
    } catch (cause) {
      const message=cause instanceof Error?cause.message:'';
      failure=olderMac(cause)?'이 기능을 사용하려면 Mac의 AgentsToZ를 업데이트해 주세요.':message===MOBILE_AGENTS_PERMISSION?message:'';
    } finally {
      openInFlight.current=false;
    }
    if(!mounted.current)return;
    if(outcome?.status==='opened'){
      if(row.surface==='desktop-app'&&row.agent==='codex'&&row.open!=='app'&&outcome.brought!=='window'){
        setOpening({...press,phase:'done',text:'이 Codex 대화의 창을 확인하지 못했습니다. 목록을 새로고침하거나 Mac에서 대화를 직접 열어 주세요.'});
        return;
      }
      const brought=outcome.brought==='window'?'이 에이전트의 창을 앞으로 가져왔습니다.':outcome.brought==='app'?'이 에이전트의 앱을 앞으로 가져왔습니다.':'';
      const fingerprint=live.current?outcome.screenFingerprint:null;
      const viewer=fingerprint?onOpenViewer:undefined;
      setOpening({...press,phase:'done',text:`${brought}${brought?' ':''}${viewer?'Mac 화면을 엽니다.':onOpenScreen?`Mac 화면에서 ${hostName||'이 Mac'}을(를) 선택하세요.`:'Mac 화면 보기로 확인하세요.'}`});
      if(fingerprint&&viewer){
        setViewing(null);viewingRef.current=false;
        viewer(fingerprint);
      }else if(live.current)onOpenScreen?.();
    } else if(outcome?.status==='refused'){
      setOpening({...press,phase:'done',text:MOBILE_AGENT_OPEN_TEXT[outcome.code]});
      if(outcome.code==='ref-expired'||outcome.code==='session-ended'||outcome.code==='session-moved')readRef.current(true);
    } else if(failure){
      setOpening({...press,phase:'done',text:failure});
    } else {
      // Unknown outcome: the Mac may already have switched. Never resend on its own; the person may ask for the same receipt.
      setOpening({...press,phase:'uncertain',text:'Mac의 응답을 받지 못했습니다. 이미 앞으로 가져왔을 수 있습니다.'});
    }
  };

  const current=snapshot?.host===host?snapshot:null;
  const saved=!!current?.saved;
  // A saved row's age was true when it was saved; show it as of now.
  const savedFor=saved?Math.max(0,Math.floor((Date.now()-current!.at)/1000)):0;
  const rows=current?.rows??[];
  const active=heldActive.rows.map(item=>item.row);
  // An idle row recorded before the person's 「숨기기」 stays hidden; anything that works again comes back on its own.
  const idleRows=(overlay?overlay.idle:rows.filter(r=>r.state==='idle')).filter(r=>(current?current.at:0)-r.ageSeconds*1000>cleared);
  // 「안 읽음만」 hides 대기 중 as a whole; the note says how many rows are hidden and 「모두 보기」 brings them back.
  const idle=unreadOnly?[]:idleRows;
  const hiddenByUnread=unreadOnly?allActive.length-listedActive.length+idleRows.length:0;
  const counts=remoteAgentsGroupCounts(active,overlay?.presentation);
  const shownIdle=allIdle?idle:idle.slice(0,IDLE_SHOWN);
  const sending=opening?.phase==='sending';
  const stale=!online||!!error;
  // The view's order is the list's: 활동 중, then the 대기 중 rows shown.
  const ordered=[...active,...shownIdle];
  const viewIndex=viewing?(()=>{const byRef=ordered.findIndex(r=>r.ref===viewing.ref);return byRef>=0?byRef:ordered.findIndex(r=>agentKey(r)===viewing.key);})():-1;
  const preview=(r:MobileAgentRow)=>{
    if(r.kind==='workroom')activity.acknowledge({id:r.ref});
    setViewing({ref:r.ref,key:agentKey(r)});
  };
  const opensViaPreview=(r:MobileAgentRow)=>r.kind==='external'&&screenSupported&&
    (r.surface!=='desktop-app'||!(onOpenViewer||onOpenScreen));
  const press=(r:MobileAgentRow,mine?:Opening)=>{
    if(saved)return;
    if(!noteDismissed)dismissNote();
    if(opensViaPreview(r)&&!mine){preview(r);return;}
    setMenuFor('');
    void open(r,mine?.phase==='uncertain'?mine:undefined);
  };
  const closeView=()=>{setViewing(null);viewingRef.current=false;readRef.current();};
  const row=(r:MobileAgentRow)=>{
    const mine=opening?.ref===r.ref?opening:null;
    const where=r.kind==='workroom'?'워크룸':MOBILE_AGENT_SURFACE_LABEL[r.surface];
    const shown=overlay?.presentation.get(r.ref);
    const action=saved?'지난번에 받은 목록':r.kind==='workroom'?'휴대폰에서 이어 열기':opensViaPreview(r)?'화면 보기':'Mac 화면으로 열기';
    return <li key={r.ref}>
      <button type="button" className="workspace-agents__row" data-state={r.state} data-kind={r.kind} data-tone={shown?.tone} data-saved={saved?'true':undefined} data-testid={`remote-agent-${r.ref}`}
        aria-label={`${r.project} · ${MOBILE_AGENT_LABEL[r.agent]} · ${shown?.label??mobileAgentStatusLabel(r)} · ${where} · ${action}`}
        disabled={saved||!online||!ready||sending} onClick={()=>press(r,mine?.phase==='uncertain'?mine:undefined)}>
        {/* A saved row does not spin and carries the plain mark: whether it still works is what the live list will say. */}
        <span className="workspace-agents__icon">{saved?<span className="workspace-agents__dot" aria-hidden="true"/>:<StateMark row={r} shown={shown}/>}</span>
        <span className="workspace-agents__body">
          <span className="workspace-agents__top"><strong>{r.project} · {MOBILE_AGENT_LABEL[r.agent]}</strong><time>{mobileAgentAge(r.ageSeconds+savedFor)}</time></span>
          {/* The saved copy holds no title and no branch (src/remoteAgentsListCache.ts): it says neither, rather than 「브랜치 없음」. */}
          {!saved&&<span className="workspace-agents__title">{shown?(shown.group!=='waiting'&&<em data-tone={shown.tone} data-testid={`remote-agent-activity-${r.ref}`}>{shown.label}</em>):r.state==='needs-answer'&&<em>답 필요</em>}{r.kind==='external'&&r.state==='working'&&<span className="workspace-agents__recent">최근 활동</span>}{r.title??(r.kind==='workroom'?'워크룸 대화':`${where} 대화`)}</span>}
          <span className="workspace-agents__meta"><AgentMark agent={r.agent}/>{!saved&&<span>{r.branch??'브랜치 없음'}</span>}<span className="workspace-agents__where">{where}</span></span>
          {mine&&<small role="status" className="workspace-agents__opening" data-testid={`remote-agent-status-${r.ref}`}>{mine.phase==='uncertain'?`${mine.text} 눌러서 결과를 다시 확인합니다.`:mine.text}</small>}
        </span>
      </button>
      {/* Keep secondary actions behind ⋯ so the workroom row can open its existing session directly. */}
      {!saved&&(r.kind==='workroom'||r.surface==='desktop-app')&&<button type="button" className="workspace-agents__overflow" data-testid={`remote-agent-more-${r.ref}`}
        aria-label={`${r.project} · ${MOBILE_AGENT_LABEL[r.agent]} 더보기`} aria-expanded={menuFor===r.ref} onClick={()=>setMenuFor(current=>current===r.ref?'':r.ref)}><MoreHorizontal aria-hidden="true"/></button>}
      {!saved&&menuFor===r.ref&&(r.kind==='workroom'||r.surface==='desktop-app')&&<div className="workspace-agents__menu" data-testid={`remote-agent-menu-${r.ref}`}>
        {r.kind==='workroom'&&screenSupported&&<button type="button" className="remote-secondary" disabled={!online||!ready||sending} onClick={()=>preview(r)}>화면 미리보기</button>}
        <RemoteManagedIdentityCopy key={`${host}:${r.projectId}:${r.ref}`} targetId={r.projectId}
          {...(r.kind==='workroom'?{sessionId:r.ref}:{agentRef:r.ref})}
          disabled={!online||!ready} transport={request=>transportRef.current(request,{pressed:true})} className="remote-secondary"/></div>}
    </li>;
  };
  return <section className="workspace-agents" aria-label="에이전트" data-testid="remote-agents-list">
    <div className="workspace-agents__head"><div><h2>에이전트{noteDismissed&&<button type="button" className="workspace-agents__info" data-testid="remote-agents-note-info"
      aria-label="에이전트 목록 도움말" aria-expanded={noteShown} onClick={()=>setNoteShown(v=>!v)}><Info aria-hidden="true"/></button>}</h2>
      <small>{hostName||'연결한 Mac'}{current&&!saved&&<> · <RemoteCheckedTime at={current.at}/></>}</small></div>
      {liveRows&&<button type="button" className="workspace-agents__unread" data-testid="remote-agents-unread-only" aria-pressed={unreadOnly}
        title="이 휴대폰에서 아직 열지 않은 응답 필요·완료·응답 멈춤만 봅니다" onClick={()=>chooseUnreadOnly(!unreadOnlyOn)}>안 읽음만</button>}
      <button type="button" className="workspace-agents__refresh" aria-label="에이전트 새로고침" disabled={!online||!ready||busy||sending||!anchor} onClick={()=>readRef.current(true)}><RefreshCw aria-hidden="true"/></button></div>
    {stale&&<p role="status" className="workspace-agents__status" data-testid="remote-agents-stale">{locked?SCREEN_LOCK_STALE_LIST:!online?'연결이 끊겼습니다.':error}{current?` ${phoneCheckedAtWords(current.at)}에 확인한 목록입니다.`:''}</p>}
    {overlay&&activity.failed&&!stale&&<p role="status" className="workspace-agents__status" data-testid="remote-agents-activity-stale">워크룸 상태를 확인하지 못했습니다.{activity.at?` ${phoneCheckedAtWords(activity.at)}에 확인한 상태입니다.`:''}</p>}
    {saved&&!stale&&<p role="status" className="workspace-agents__status" data-testid="remote-agents-saved">{remoteAgentsSavedNote(current!.at,Date.now())}</p>}
    {!ready&&online&&<p className="workspace-agents__status" role="status">프로젝트 목록을 확인한 뒤 에이전트를 불러옵니다.</p>}
    {ready&&!anchor&&<p className="workspace-agents__status">불러온 프로젝트가 없습니다.</p>}
    {!current&&ready&&anchor&&online&&!error&&<p className="workspace-agents__status" role="status">{known?'에이전트를 확인하고 있습니다…':'연결한 Mac의 기능을 확인하고 있습니다…'}</p>}
    {unreadOnly&&<p className="workspace-agents__status workspace-agents__unread-note" role="status" data-testid="remote-agents-unread-note">안 읽은 것만 보는 중 · 나머지 {hiddenByUnread}개 숨김
      <button type="button" className="workspace-agents__clear" data-testid="remote-agents-unread-all" onClick={()=>chooseUnreadOnly(false)}>모두 보기</button></p>}
    {unreadOnly&&!active.length&&<p className="workspace-agents__status" data-testid="remote-agents-unread-empty">확인할 응답·완료가 없습니다.</p>}
    {!unreadOnly&&current&&!active.length&&!idle.length&&<p className="workspace-agents__status">{rows.length?'대기 중인 에이전트를 목록에서 숨겼습니다. 새 활동이 있으면 다시 나타납니다.':'이 Mac에서 최근 하루 동안 작업한 에이전트가 없습니다.'}</p>}
    {active.length>0&&<><div className="workspace-agents__group-head"><h3>활동 중 <span>{active.length}</span></h3></div>
      {/* Not over a saved list: its states were not checked (it says no 「답 필요」 either). */}
      {!saved&&counts.length>0&&<p className="workspace-agents__counts" data-testid="remote-agents-counts">{remoteAgentsCountsText(counts)}</p>}<ul className="workspace-agents__group" data-testid="remote-agents-active" {...heldActive.handlers}>{active.map(row)}</ul></>}
    {idle.length>0&&<><div className="workspace-agents__group-head"><h3>대기 중 <span>{idle.length}</span></h3>
      <button type="button" className="workspace-agents__clear" data-testid="remote-agents-clear" onClick={()=>{const at=current?.at??Date.now();writeCleared(host,at);setCleared(at);setAllIdle(false);}}>숨기기</button></div>
      <ul className="workspace-agents__group">{shownIdle.map(row)}</ul>
      {idle.length>IDLE_SHOWN&&<button type="button" className="workspace-agents__more" onClick={()=>setAllIdle(v=>!v)}>{allIdle?'접기':`모두 보기 · ${idle.length}개`}</button>}</>}
    {viewing&&viewIndex>=0&&<RemoteAgentScreen rows={ordered} index={viewIndex} hostName={hostName} online={online} locked={locked} transport={transportRef.current}
      onIndex={i=>{const next=ordered[i];if(next)setViewing({ref:next.ref,key:agentKey(next)});}} onClose={closeView}
      opening={opening&&opening.ref===ordered[viewIndex]!.ref?{text:opening.text,sending:opening.phase==='sending'}:null}
      onOpen={r=>{if(r.kind==='workroom'){setViewing(null);}void open(r,opening?.ref===r.ref&&opening.phase==='uncertain'?opening:undefined);}}
      onStale={()=>readRef.current(true)}
      onUnsupported={r=>{setScreenSupported(false);setViewing(null);viewingRef.current=false;if(r.kind!=='workroom')void open(r);}}
      isOlderMac={olderMac}/>}
    {(!noteDismissed||noteShown)&&<div className="workspace-agents__note-wrap"><small className="workspace-agents__note" data-testid="remote-agents-note">워크룸을 누르면 휴대폰에서 바로 이어집니다. {screenSupported?'워크룸 화면을 둘러보려면 더보기에서 미리보기를 여세요. ':''}다른 앱의 에이전트는 Mac에서 앞으로 가져온 뒤 Mac 화면으로 엽니다. 허용된 프로젝트의 Claude·Codex 대화와 워크룸만 보입니다. 외부 앱의 활동 상태는 마지막 활동 시각을 기준으로 표시합니다.{overlay?' 워크룸 상태는 Mac이 판단한 것이고, 완료 표시는 이 휴대폰에서 열면 사라집니다.':''}</small>
      <button type="button" className="workspace-agents__note-close" data-testid="remote-agents-note-close" aria-label="도움말 닫기" onClick={dismissNote}><X aria-hidden="true"/></button></div>}
  </section>;
}
