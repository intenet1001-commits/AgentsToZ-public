import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {ChevronRight,MessageSquare,Monitor,Plus,RefreshCw,Search,X} from 'lucide-react';
import {AiTerminalPanel,type AiTerminalEntry} from './AiTerminalPanel';
import {localWorkroomTransport} from './aiTerminalClient';
import {communityWorkroomTransport,listCommunityControlDevices,type CommunityControlDevice} from './agentDialogueControlClient';
import {COMMUNITY_BYPASS_UNAVAILABLE} from './workroomDeviceLabel';
import {communityStaleDevices} from './communityDeviceLiveness';
import {communityDeviceSignals} from './communityDeviceLiveness';
import {observedLine} from './readingFreshness';
import {CommunityChatPanel} from './CommunityChatPanel';
import {useWorkroomSessionTitles} from './useWorkroomSessionTitles';
import {WorkroomConversationPanel} from './WorkroomConversationPanel';
import {ExternalSessionDirectory} from './ExternalSessionDirectory';
import {WorkroomRestartBanner,type WorkroomRestartOpened} from './WorkroomRestartBanner';
import {WorkroomDeviceAccess} from './WorkroomDeviceAccess';
import type {CommunityMentionDeviceProjects} from './workroomCommunityMention';
import type {AiTerminalSummary} from './aiTerminalProtocol';
import {openWorkroomWindow} from './workroomPopoutClient';
import {workroomRequestPreviews} from './workroomRequestPreview';
import {workroomPopoutTitle} from './workroomPopout';
import {WORKROOM_DEVICE_EVENT,takePendingWorkroomDeviceRequest,workroomDeviceRequest,type WorkroomDeviceRequest} from './workroomDeviceSelection';
import {SESSION_DIRECTORY_MAX_DEVICES,SessionDirectoryInventory,sessionDirectoryDeviceKey,sessionDirectoryLiveGroups,sessionDirectoryRowCard,sessionDirectoryStartProjects,type SessionDirectorySnapshot} from './workroomSessionDirectoryModel';
import {thisDevice,useSessionHoverCards,type SessionHoverAnchorProps} from './SessionHoverCard';
import {sessionHoverCard} from './sessionHoverCardModel';
import {lastWorkroomTurnChanges} from './workroomTurnChangesClient';
import {createSessionDirectoryLoader,createSessionDirectoryRequesters,localSessionDirectoryDevice as localDevice,peerSessionDirectoryDevice as peerDevice,sessionDirectoryPeers} from './sessionDirectoryLoader';
import {publishSessionDirectorySnapshots} from './sessionDirectorySnapshotCache';
import {WORKROOM_DIRECTORY_VIEW_EVENT,WORKROOM_DIRECTORY_VIEWS,WORKROOM_SESSION_OPEN_EVENT,decideWorkroomSessionOpen,requestWorkroomSessionOpen,takePendingWorkroomDirectoryView,takePendingWorkroomSessionOpen,workroomDirectoryViewRequest,workroomSessionOpenRequest,WORKROOM_SESSION_OPEN_TTL_MS,type WorkroomDirectoryView,type WorkroomSessionOpenRequest} from './workroomSessionOpenRequest';
import {SessionHistoryList} from './SessionHistoryList';
import {useWorkroomActivitySnapshot,useWorkroomSeen} from './useWorkroomActivity';
import {workroomAttentionCount,workroomOutputAge} from './workroomActivityView';
import {sliceAcrossGroups} from './incrementalList';
import type {SessionDirectoryLiveGroup,SessionDirectoryLiveRow} from './workroomSessionDirectoryModel';
import {IncrementalListMore,useIncrementalRender} from './components/IncrementalListMore';
import './WorkroomSessionDirectory.css';

/** The desktop the one-bar dialog is for: a fine pointer and a window as wide as the Workroom rail (880px). */
const DESK_HEADER_QUERY='(pointer:fine) and (min-width:880px)';
function useMediaMatch(query:string){
  const read=()=>typeof window!=='undefined'&&typeof window.matchMedia==='function'&&window.matchMedia(query).matches;
  const [matches,setMatches]=useState(read);
  useEffect(()=>{
    if(typeof window==='undefined'||typeof window.matchMedia!=='function')return;
    const list=window.matchMedia(query),update=()=>setMatches(list.matches);update();
    list.addEventListener('change',update);return()=>list.removeEventListener('change',update);
  },[query]);
  return matches;
}

type PanelProps=React.ComponentProps<typeof AiTerminalPanel>;
type OpenView={key:string;deviceId:string;entry:AiTerminalEntry;notice:string;savedTitle?:string};
type PendingEntry={id:string;key:string;deviceId:string;entry:AiTerminalEntry;label:string};
const REFRESH_MS=15_000;
/** #4: the last 「기기별 | 시간순」 choice — a viewer convenience only; unreadable storage falls back to 「기기별」. */
export const SESSION_DIRECTORY_VIEW_KEY='agentstoz-session-directory-view';
const readStoredView=():WorkroomDirectoryView=>{try{const value=localStorage.getItem(SESSION_DIRECTORY_VIEW_KEY);return WORKROOM_DIRECTORY_VIEWS.includes(value as WorkroomDirectoryView)?value as WorkroomDirectoryView:'devices';}catch{return 'devices';}};
const storeView=(view:WorkroomDirectoryView)=>{try{localStorage.setItem(SESSION_DIRECTORY_VIEW_KEY,view);}catch{/* the choice is not kept */}};
const MAX_PENDING_ENTRIES=8;
const viewBinding=(value:OpenView|null)=>value?`${value.key}:${value.deviceId}:${value.entry.nonce}`:'';
const observedLabel=(value:number|null)=>value?new Date(value).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit',second:'2-digit'}):'아직 확인하지 않음';
const startedLabel=(value:string)=>new Date(value).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});

/** A clock for 「N분 전 출력」 that only ticks while the directory is shown. */
function useMinuteClock(active:boolean){
  const [now,setNow]=useState(()=>Date.now());
  useEffect(()=>{if(!active)return;setNow(Date.now());const timer=setInterval(()=>setNow(Date.now()),15_000);return()=>clearInterval(timer);},[active]);
  return now;
}

type RowHover=(snapshot:SessionDirectorySnapshot,row:SessionDirectoryLiveRow)=>SessionHoverAnchorProps;

/**
 * One live row. Rows sit under their state's heading, so the state word is read out but not shown (the dot stays).
 * #8: the hover card replaces the row's title tip (project, device, branch, this turn, state and start, account, ⌥ hint).
 */
function SessionDirectoryRowButton({snapshot,row,opening,now,hover,onOpen}:{snapshot:SessionDirectorySnapshot;row:SessionDirectoryLiveRow;opening:string;now:number;hover:RowHover;onOpen:(session:AiTerminalSummary,newWindow:boolean)=>void}){
  return <button type="button" className="session-directory-row" data-testid="session-directory-row" data-session-key={row.key} data-activity={row.presentation.tone} disabled={!!opening}
    {...hover(snapshot,row)} onClick={event=>onOpen(row.session,event.altKey)}>
    <span className={`session-directory-state session-directory-state--${row.presentation.tone}`} aria-hidden="true"/>
    <span className="session-directory-row-state session-directory-sr" data-testid="session-directory-row-state">{row.presentation.label}</span>
    {row.requestPreview?<span className="session-directory-row-label"><span className="session-directory-row-title" data-testid="session-directory-row-request">{row.requestPreview}</span><small>{row.label}</small></span>
      :<span className="session-directory-row-title">{row.label}</span>}
    <span className="session-directory-row-meta">{row.activity?workroomOutputAge(row.activity.lastOutputAt,now):`${startedLabel(row.session.createdAt)} 시작`}</span>
    <ChevronRight size={15}/>
  </button>;
}

/** Live sessions first: one line each, grouped 작업 중 → 완료 → 대기 → 종료 (the host's own activity). 「응답 필요」 is pinned above. */
function SessionDirectoryLiveList({snapshot,query,all,opening,now,hover,onOpen}:{snapshot:SessionDirectorySnapshot;query:string;all:SessionDirectoryLiveGroup[];opening:string;now:number;hover:RowHover;onOpen:(session:AiTerminalSummary,newWindow:boolean)=>void}){
  const groups=all.filter(group=>group.id!=='needs-answer');
  const total=groups.reduce((count,group)=>count+group.rows.length,0);
  const {limit,showMore}=useIncrementalRender(total,`${sessionDirectoryDeviceKey(snapshot.device)}:${query}`);
  const shown=sliceAcrossGroups(groups.map(group=>({key:group.id,items:group.rows})),limit);
  if(!snapshot.observedAt)return null;
  if(!all.length)return <p className="session-directory-live-empty">{query?'검색에 맞는 세션이 없습니다.':'실행 중인 세션이 없습니다.'}</p>;
  if(!total)return null;
  return <div className="session-directory-live" data-testid="session-directory-live">
    {shown.map(slice=>{const group=groups.find(item=>item.id===slice.key)!;return <section key={group.id} className="session-directory-live-group" data-testid="session-directory-live-group" data-group={group.id} aria-label={`${group.title} ${slice.total}개`}>
      <h4>{group.title}<small>{slice.total}</small></h4>
      <ul>{slice.items.map(row=><li key={row.key}><SessionDirectoryRowButton snapshot={snapshot} row={row} opening={opening} now={now} hover={hover} onOpen={onOpen}/></li>)}</ul>
    </section>;})}
    <IncrementalListMore shown={limit} total={total} onMore={showMore} testId="session-directory-live-more"/>
  </div>;
}

/** Starting a conversation in a project with no live session: folded below everything else. */
function SessionDirectoryStartList({snapshot,query,onStart}:{snapshot:SessionDirectorySnapshot;query:string;onStart:(targetId:string)=>void}){
  const projects=useMemo(()=>sessionDirectoryStartProjects(snapshot,query),[snapshot,query]);
  const {limit,showMore}=useIncrementalRender(projects.length,`${sessionDirectoryDeviceKey(snapshot.device)}:${query}`);
  if(!projects.length)return null;
  return <details className="session-directory-start" data-testid="session-directory-start">
    <summary>프로젝트에서 새 세션 시작<small>{projects.length}개</small></summary>
    <ul>{projects.slice(0,limit).map(project=><li key={project.targetId}><button type="button" className="session-directory-new" data-testid="session-directory-start-project" onClick={()=>onStart(project.targetId)}><Plus size={14}/>{project.label}</button></li>)}</ul>
    <IncrementalListMore shown={limit} total={projects.length} onMore={showMore} testId="session-directory-start-more"/>
  </details>;
}

/** Project conversations across the current Mac and community Macs; viewing never starts a CLI. */
export function WorkroomSessionDirectory(props:PanelProps&{onEntryConsumed?:(nonce:number)=>void}){
  const [documentVisible,setDocumentVisible]=useState(()=>typeof document==='undefined'||document.visibilityState!=='hidden');
  const visible=props.visible!==false&&documentVisible;
  const propsRef=useRef(props);propsRef.current=props;
  const [snapshots,setSnapshots]=useState<SessionDirectorySnapshot[]>([]);
  const [devices,setDevices]=useState<CommunityControlDevice[]>([]);
  const devicesRef=useRef(devices);devicesRef.current=devices;
  const [unread,setUnread]=useState(0);
  const [deviceError,setDeviceError]=useState('');
  /** This Mac's community membership from the last roster read; null while unknown or after a failed read (review B-6). */
  const [communityInside,setCommunityInside]=useState<boolean|null>(null);
  const [deviceLoading,setDeviceLoading]=useState(false);
  const [limited,setLimited]=useState(false);
  const [filter,setFilter]=useState('all');
  const [query,setQuery]=useState('');
  const activity=useWorkroomActivitySnapshot();
  const [savedOpen,setSavedOpen]=useState(false);
  const [savedSummary,setSavedSummary]=useState<{count:number;more:boolean;pending:number;loaded:boolean}|null>(null);
  const [view,setView]=useState<OpenView|null>(null);
  const [viewOpen,setViewOpen]=useState(false);
  const [pendingOpen,setPendingOpen]=useState(false);
  // One title bar (wr-type, 2026-12-01): on a desktop the session header inside the dialog carries the device and the
  // close button (AiTerminalPanel `headerSlot`), so the dialog's own bar is not drawn. The phone keeps its bar.
  const [headerSlot,setHeaderSlot]=useState<HTMLElement|null>(null);
  const deskPointer=useMediaMatch(DESK_HEADER_QUERY);
  const viewRef=useRef(view);viewRef.current=view;
  const [draftDirty,setDraftDirty]=useState(false);
  const dirtyRef=useRef({binding:'',dirty:false});
  const [pendingEntries,setPendingEntries]=useState<PendingEntry[]>([]);
  const pendingEntriesRef=useRef(pendingEntries);pendingEntriesRef.current=pendingEntries;
  const [activeSession,setActiveSession]=useState<{id:string;label:string}|null>(null);
  const activeSessionId=useRef<string|null>(null);
  const [notice,setNotice]=useState('');
  const [opening,setOpening]=useState('');
  const [pendingDevice,setPendingDevice]=useState<WorkroomDeviceRequest|null>(()=>takePendingWorkroomDeviceRequest());
  // B0: a session another screen asked to open (requestWorkroomSessionOpen); opened through `openSession` below.
  const [openRequest,setOpenRequest]=useState<WorkroomSessionOpenRequest|null>(()=>takePendingWorkroomSessionOpen());
  // #4: 「기기별」 (each device's sections) or 「시간순」 (one list by time). A saved conversation asked for by another screen
  // shows 「시간순」 and opens that conversation's review there.
  const [directoryView,setDirectoryViewState]=useState<WorkroomDirectoryView>(()=>{const pending=takePendingWorkroomDirectoryView();const initial=openRequest&&'conversationId' in openRequest?'timeline':pending?.view??readStoredView();return initial;});
  const setDirectoryView=useCallback((next:WorkroomDirectoryView)=>{setDirectoryViewState(next);storeView(next);},[]);
  const [focusConversation,setFocusConversation]=useState<{id:string;nonce:number}|null>(null);
  const inventory=useRef<SessionDirectoryInventory|null>(null);
  const refreshAll=useRef<()=>void>(()=>{});
  const nonce=useRef(0),actionGeneration=useRef(0),entryApplied=useRef<number|undefined>(undefined);
  const dialog=useRef<HTMLDialogElement>(null);
  const snapshotsRef=useRef(snapshots);snapshotsRef.current=snapshots;
  // Keep one open view's owner and draft when that Mac leaves the community roster.
  const retainedViewSnapshot=useRef<SessionDirectorySnapshot|null>(null);
  useEffect(()=>{const onVisibility=()=>setDocumentVisible(document.visibilityState!=='hidden');document.addEventListener('visibilitychange',onVisibility);return()=>document.removeEventListener('visibilitychange',onVisibility);},[]);
  // Owner-checked requesters (src/sessionDirectoryLoader.ts, B0): one object for this view's life, reading the roster ref.
  const [requesters]=useState(()=>createSessionDirectoryRequesters(()=>devicesRef.current));
  const {assertDeviceOwner,ownedTerminalTransport,requester}=requesters;

  useEffect(()=>{
    if(!visible)return;
    let alive=true,listFlight:Promise<void>|null=null;
    const current=new SessionDirectoryInventory(createSessionDirectoryLoader({projects:()=>propsRef.current.projects,opsTargetId:()=>propsRef.current.opsTargetId,requester}),()=>{if(alive)setSnapshots(current.snapshots());},Date.now,snapshotsRef.current);
    inventory.current=current;
    const configure=(peers:readonly CommunityControlDevice[])=>current.configure([localDevice(propsRef.current.deviceName),...peers.map(peerDevice)]);
    configure(devicesRef.current);void current.refresh();
    const loadDevices=()=>{
      if(listFlight)return listFlight;
      setDeviceLoading(true);
      listFlight=listCommunityControlDevices().then(result=>{
        if(!alive)return;
        const {peers,limited}=sessionDirectoryPeers(result.devices);
        setLimited(limited);setDevices(peers);devicesRef.current=peers;
        setUnread(result.unread);setDeviceError('');setCommunityInside(result.inside);configure(peers);
        const keys=new Set(['local',...peers.map(peer=>peer.endpointId)]);
        requesters.retain(keys);
        setFilter(previous=>previous==='all'||keys.has(previous)?previous:'all');
        setPendingDevice(previous=>{if(previous?.device&&!keys.has(previous.device)){setNotice('요청한 기기가 현재 연결 목록에 없습니다. 기기를 다시 선택해 주세요.');return null;}return previous;});
        void current.refresh();
      }).catch(error=>{if(alive){setDeviceError(error instanceof Error?error.message:'함께 연결된 기기를 확인하지 못했습니다.');setCommunityInside(null);}})
        .finally(()=>{listFlight=null;if(alive)setDeviceLoading(false);});
      return listFlight;
    };
    const refresh=()=>{void current.refresh();void loadDevices();};
    refreshAll.current=refresh;void loadDevices();
    const timer=setInterval(refresh,REFRESH_MS);
    return()=>{alive=false;clearInterval(timer);current.dispose();if(inventory.current===current)inventory.current=null;refreshAll.current=()=>{};actionGeneration.current++;};
  },[visible,requester,requesters]);
  // B0: other screens (the main window's palette) draw these at once; they never send a request through this mirror.
  useEffect(()=>{if(snapshots.length)publishSessionDirectorySnapshots(snapshots);},[snapshots]);

  // A changed registry is authoritative, without restarting a directory poll on every port status update.
  const projectKey=JSON.stringify([props.projects,props.deviceName,props.opsTargetId]);
  useEffect(()=>{
    const current=inventory.current;if(!current)return;
    current.configure([localDevice(propsRef.current.deviceName),...devicesRef.current.map(peerDevice)]);
    void current.refreshDevice('local');
  },[projectKey]);
  useEffect(()=>{
    const onRequest=(event:Event)=>{const request=workroomDeviceRequest((event as CustomEvent).detail);if(!request)return;takePendingWorkroomDeviceRequest();setPendingDevice(request);setFilter(request.device||'local');refreshAll.current();};
    window.addEventListener(WORKROOM_DEVICE_EVENT,onRequest);
    return()=>window.removeEventListener(WORKROOM_DEVICE_EVENT,onRequest);
  },[]);
  useEffect(()=>{
    const onOpenRequest=(event:Event)=>{const request=workroomSessionOpenRequest((event as CustomEvent).detail);if(!request)return;takePendingWorkroomSessionOpen();setOpenRequest(request);};
    window.addEventListener(WORKROOM_SESSION_OPEN_EVENT,onOpenRequest);
    return()=>window.removeEventListener(WORKROOM_SESSION_OPEN_EVENT,onOpenRequest);
  },[]);
  // Keep the last panel mounted without readers/xterm while closed, so X/Escape preserves its draft.
  const closeView=useCallback(()=>{actionGeneration.current++;setOpening('');setViewOpen(false);},[]);
  // A requested view (「기록」) or saved conversation is what goes on screen: a session view left open when the tab was hidden
  // would otherwise come back as a modal over it (integration review F7). Closing keeps that view and its draft —
  // 「워크룸 다시 보기」 brings it back.
  useEffect(()=>{
    const onViewRequest=(event:Event)=>{const request=workroomDirectoryViewRequest((event as CustomEvent).detail);if(!request)return;takePendingWorkroomDirectoryView();setDirectoryView(request.view);closeView();};
    window.addEventListener(WORKROOM_DIRECTORY_VIEW_EVENT,onViewRequest);
    return()=>window.removeEventListener(WORKROOM_DIRECTORY_VIEW_EVENT,onViewRequest);
  },[setDirectoryView,closeView]);
  // A saved conversation request (this Mac only): 「시간순」 shows it and opens its review — never an execute.
  useEffect(()=>{
    if(!visible||!openRequest||!('conversationId' in openRequest))return;
    // The search left in the box would hide the requested conversation (review B-4): the request clears it, as it does a filter.
    setDirectoryView('timeline');setFilter(previous=>previous==='all'||previous==='local'?previous:'all');setQuery('');closeView();
    setFocusConversation({id:openRequest.conversationId,nonce:openRequest.nonce});setOpenRequest(null);
  },[openRequest,visible,setDirectoryView,closeView]);
  const onFocusConsumed=useCallback((found:boolean)=>{setFocusConversation(null);if(!found)setNotice('요청한 저장된 대화를 읽어 온 목록에서 찾지 못했습니다. 「더 보기」로 이전 기록을 확인하세요.');},[]);
  // A waiting request lapses after its TTL (30 s): an old intent never opens a session later by surprise. A live-session
  // request that lapses without being opened or refused says so (review B-7) — the palette click must not just vanish.
  const openRequestTried=useRef<{nonce:number;refreshed:boolean;refused:boolean}|null>(null);
  const lapseOpenRequest=useCallback((request:WorkroomSessionOpenRequest)=>{
    setOpenRequest(current=>current===request?null:current);
    const refused=openRequestTried.current?.nonce===request.nonce&&openRequestTried.current.refused;
    if('sessionId' in request&&!refused)setNotice('요청한 세션을 찾지 못해 열지 않았습니다 — 그 기기가 목록에 없거나 아직 확인되지 않았습니다.');
  },[]);
  useEffect(()=>{
    if(!openRequest)return;
    const timer=setTimeout(()=>lapseOpenRequest(openRequest),Math.max(0,openRequest.requestedAt+WORKROOM_SESSION_OPEN_TTL_MS-Date.now())+1);
    return()=>clearTimeout(timer);
  },[openRequest,lapseOpenRequest]);

  useEffect(()=>{
    const element=dialog.current;if(!element)return;
    if(visible&&viewOpen&&!element.open)element.showModal();
    else if((!visible||!viewOpen)&&element.open)element.close();
    return()=>{if(element.open)element.close();};
  },[!!view,viewOpen,visible]);
  const hasUnsentDraft=useCallback(()=>dirtyRef.current.binding===viewBinding(viewRef.current)&&dirtyRef.current.dirty,[]);
  const preserveDraft=useCallback(()=>{
    if(!hasUnsentDraft())return false;
    setNotice('작성 중인 요청을 보존했습니다. 먼저 전송하거나 비운 뒤 다른 대화를 열어 주세요.');setViewOpen(true);return true;
  },[hasUnsentDraft]);
  const replaceView=useCallback((next:OpenView)=>{
    const same=viewBinding(next)===viewBinding(viewRef.current);
    viewRef.current=next;
    if(!same){const dirty=!!next.entry.prompt?.length;dirtyRef.current={binding:viewBinding(next),dirty};setDraftDirty(dirty);setActiveSession(null);activeSessionId.current=next.entry.sessionId??null;}
    setView(next);setViewOpen(true);
  },[]);
  const holdEntry=useCallback((next:PendingEntry)=>{
    const prior=pendingEntriesRef.current;
    if(prior.some(item=>item.id===next.id))return true;
    if(prior.length>=MAX_PENDING_ENTRIES){setNotice('대기 요청이 8개입니다. 보관한 요청을 먼저 확인해 주세요. 새 요청은 아직 추가하지 않았습니다.');return false;}
    const held=[...prior,next];pendingEntriesRef.current=held;setPendingEntries(held);
    setNotice('작성 중인 요청을 보존하고 새 요청을 대기 목록에 보관했습니다. 기존 내용을 전송하거나 비운 뒤 직접 열 수 있습니다.');return true;
  },[]);
  const openDraft=useCallback((snapshot:SessionDirectorySnapshot,entry?:AiTerminalEntry)=>{
    if(preserveDraft())return false;
    actionGeneration.current++;setOpening('');setNotice('');
    const targetId=entry?.targetId??snapshot.opsTargetId??snapshot.projects.find(project=>project.scope!=='worktree')?.targetId??snapshot.projects[0]?.targetId??'';
    replaceView({key:sessionDirectoryDeviceKey(snapshot.device),deviceId:snapshot.device.deviceId,entry:{...entry,nonce:++nonce.current,targetId},notice:''});return true;
  },[preserveDraft,replaceView]);
  useEffect(()=>{
    if(!visible||!props.entry||entryApplied.current===props.entry.nonce)return;
    const local=snapshots.find(snapshot=>snapshot.device.local);if(!local)return;
    const entry=props.entry,held=hasUnsentDraft();
    const accepted=held?holdEntry({id:`external:${entry.nonce}`,key:'local',deviceId:local.device.deviceId,entry:{...entry},label:entry.title||local.projects.find(project=>project.targetId===entry.targetId)?.label||'이 기기의 새 요청'}):openDraft(local,entry);
    if(!accepted)return;
    entryApplied.current=entry.nonce;if(!held)setFilter('local');props.onEntryConsumed?.(entry.nonce);
  },[props.entry?.nonce,snapshots,openDraft,visible,hasUnsentDraft,holdEntry,pendingEntries.length]);
  useEffect(()=>{
    if(!visible||!pendingDevice)return;
    const key=pendingDevice.device||'local';setFilter(key);
    if(!pendingDevice.ops){setPendingDevice(null);return;}
    const snapshot=snapshots.find(item=>sessionDirectoryDeviceKey(item.device)===key);
    if(!snapshot?.observedAt)return;
    if(!snapshot.opsTargetId){setNotice(`${snapshot.device.label}의 총괄 프로젝트를 확인하지 못했습니다.`);setPendingDevice(null);return;}
    const entry={nonce:0,targetId:snapshot.opsTargetId};
    const accepted=hasUnsentDraft()?holdEntry({id:`device:${key}:${pendingDevice.nonce}`,key,deviceId:snapshot.device.deviceId,entry,label:`${snapshot.device.label} 총괄 대화`}):openDraft(snapshot,entry);
    if(accepted)setPendingDevice(null);
  },[pendingDevice,snapshots,openDraft,visible,hasUnsentDraft,holdEntry,pendingEntries.length]);
  const openPending=(pending:PendingEntry)=>{
    if(preserveDraft())return;
    const snapshot=snapshotsRef.current.find(item=>sessionDirectoryDeviceKey(item.device)===pending.key);
    if(!snapshot||snapshot.device.deviceId!==pending.deviceId){setNotice('요청한 기기의 원래 소유자를 현재 목록에서 확인하지 못했습니다. 대기 요청은 보존했습니다.');return;}
    if(!openDraft(snapshot,pending.entry))return;
    const remaining=pendingEntriesRef.current.filter(item=>item.id!==pending.id);pendingEntriesRef.current=remaining;setPendingEntries(remaining);setFilter(pending.key);
  };
  const binding=viewBinding(view);
  const onDraftStateChange=useMemo(()=>{
    const bound=binding;return(dirty:boolean)=>{if(!bound||viewBinding(viewRef.current)!==bound)return;dirtyRef.current={binding:bound,dirty};setDraftDirty(dirty);};
  },[binding]);
  const onActiveSessionChange=useMemo(()=>{
    const bound=binding;return(session:{id:string;label:string}|null)=>{if(!bound||viewBinding(viewRef.current)!==bound)return;activeSessionId.current=session?.id??null;setActiveSession(session);};
  },[binding]);

  const openSession=async(snapshot:SessionDirectorySnapshot,session:AiTerminalSummary,savedTitle?:string,newWindow=false)=>{
    const key=sessionDirectoryDeviceKey(snapshot.device);
    const same=viewRef.current?.key===key&&viewRef.current.deviceId===snapshot.device.deviceId&&activeSessionId.current===session.id;
    if(!snapshot.device.local&&!same&&preserveDraft())return;
    const action=++actionGeneration.current;
    setOpening(`${key}:${session.id}`);setNotice('');
    try{
      const fresh=await inventory.current?.refreshDevice(key);
      if(action!==actionGeneration.current)return;
      if(!fresh||fresh.error)throw new Error(fresh?.error||'그 기기의 현재 목록을 확인하지 못했습니다.');
      if(fresh.device.deviceId!==snapshot.device.deviceId)throw new Error('대상 기기의 연결 소유자가 변경됐습니다. 원래 기기를 다시 확인해 주세요.');
      const exact=fresh.sessions.find(candidate=>candidate.id===session.id&&candidate.targetId===session.targetId&&candidate.agent===session.agent);
      if(!exact)throw new Error('이 세션이 현재 목록에 없습니다. 목록을 새로고침해 주세요.');
      const project=fresh.projects.find(candidate=>candidate.targetId===exact.targetId);
      const previous=viewRef.current?.key===key&&viewRef.current.deviceId===fresh.device.deviceId&&activeSessionId.current===exact.id?viewRef.current:null;
      const entry=previous?.entry??{nonce:++nonce.current,targetId:exact.targetId,sessionId:exact.id,agent:exact.agent};
      if(fresh.device.local){
        try{
          const windowTitle=workroomPopoutTitle(project?.label??'프로젝트',exact.agent,savedTitle);
          // One window: an open Workroom window is focused and selects the session (⌥-click asks for another window).
          const outcome=await openWorkroomWindow({sessionId:exact.id,targetId:exact.targetId,agent:exact.agent,bypassPermissions:propsRef.current.bypassPermissions??true},windowTitle,{newWindow});
          if(action===actionGeneration.current&&outcome==='opened')setNotice(`${project?.label??'프로젝트'}의 워크룸을 열었습니다.`);
          return;
        }catch(error){
          if(action!==actionGeneration.current)return;
          if(!previous&&preserveDraft())return;
          replaceView({key,deviceId:fresh.device.deviceId,entry,savedTitle,notice:`새 창을 열지 못해 이 화면에서 크게 엽니다. ${error instanceof Error?error.message:String(error)}`});return;
        }
      }
      if(!previous&&preserveDraft())return;
      replaceView({key,deviceId:fresh.device.deviceId,entry,notice:''});
    }catch(error){if(action===actionGeneration.current)setNotice(error instanceof Error?error.message:String(error));}
    finally{if(action===actionGeneration.current)setOpening('');}
  };

  // Desk review 3921 ⑥b: the one session a person reopened from the restart banner opens like the palette's request — the
  // same `openSession` below (a fresh read, the owner check, an unsent draft kept, one window focused and selected). A batch
  // only refreshes the lists; nothing is sent again.
  const restartResumed=(snapshot:SessionDirectorySnapshot)=>(opened:WorkroomRestartOpened[],one:boolean)=>{
    refreshAll.current();
    if(one&&opened.length===1)requestWorkroomSessionOpen({deviceKey:sessionDirectoryDeviceKey(snapshot.device),deviceId:snapshot.device.deviceId,sessionId:opened[0]!.sessionId});
  };
  // B0: a live session asked for by another screen opens through the same `openSession` (fresh device read, owner check,
  // the unsent draft kept). An owner that changed refuses and keeps the request until it lapses; a session missing from the
  // last list gets one fresh read of that device before it is reported missing.
  const openSessionRef=useRef(openSession);openSessionRef.current=openSession;
  useEffect(()=>{
    if(!visible||!openRequest||!('sessionId' in openRequest))return;
    if(openRequestTried.current?.nonce!==openRequest.nonce)openRequestTried.current={nonce:openRequest.nonce,refreshed:false,refused:false};
    const tried=openRequestTried.current;
    const decision=decideWorkroomSessionOpen(openRequest,snapshots);
    if(decision.kind==='wait')return;
    if(decision.kind==='expired'){lapseOpenRequest(openRequest);return;}
    if(decision.kind==='refuse'){if(!tried.refused){tried.refused=true;setNotice(decision.message);}return;}
    const session=decision.snapshot.sessions.find(candidate=>candidate.id===openRequest.sessionId);
    if(!session){
      if(!tried.refreshed){tried.refreshed=true;void inventory.current?.refreshDevice(openRequest.deviceKey);return;}
      if(decision.snapshot.loading)return;
      setOpenRequest(null);setNotice('이 세션이 현재 목록에 없습니다. 목록을 새로고침해 주세요.');return;
    }
    setOpenRequest(null);void openSessionRef.current(decision.snapshot,session);
  },[openRequest,snapshots,visible,lapseOpenRequest]);

  const currentViewSnapshot=view?snapshots.find(snapshot=>sessionDirectoryDeviceKey(snapshot.device)===view.key&&snapshot.device.deviceId===view.deviceId):undefined;
  if(currentViewSnapshot)retainedViewSnapshot.current=currentViewSnapshot;
  const activeSnapshot=currentViewSnapshot??(view&&retainedViewSnapshot.current&&sessionDirectoryDeviceKey(retainedViewSnapshot.current.device)===view.key&&retainedViewSnapshot.current.device.deviceId===view.deviceId?retainedViewSnapshot.current:undefined);
  const viewConnected=!!currentViewSnapshot;
  const activeTransport=useMemo(()=>activeSnapshot?ownedTerminalTransport(activeSnapshot.device):undefined,[activeSnapshot?.device.endpointId,activeSnapshot?.device.deviceId,activeSnapshot?.device.local,activeSnapshot?.device.windowsDeviceId,ownedTerminalTransport]);
  const activeWorkspaceTransport=useMemo(()=>{
    if(!activeSnapshot||activeSnapshot.device.local)return undefined;
    const device=activeSnapshot.device,transport=communityWorkroomTransport(device.endpointId,device.windowsDeviceId);
    return ((request)=>{assertDeviceOwner(device);return transport(request);}) as typeof transport;
  },[activeSnapshot?.device.endpointId,activeSnapshot?.device.deviceId,activeSnapshot?.device.local,activeSnapshot?.device.windowsDeviceId,assertDeviceOwner]);
  const mentionDevices=useMemo<CommunityMentionDeviceProjects[]>(()=>snapshots.filter(snapshot=>sessionDirectoryDeviceKey(snapshot.device)!==view?.key).map(snapshot=>({deviceId:sessionDirectoryDeviceKey(snapshot.device),label:snapshot.device.label,...(snapshot.observedAt?{projects:snapshot.projects}:{}),...(snapshot.error?{error:snapshot.error}:{})})),[snapshots,view?.key]);
  const communityMention=useMemo(()=>mentionDevices.length?{devices:mentionDevices,requestProjects:(key:string)=>{void inventory.current?.refreshDevice(key);},requester,
    workspaceRequester:(key:string)=>{const snapshot=snapshots.find(s=>sessionDirectoryDeviceKey(s.device)===key);if(!snapshot)return null;const device=snapshot.device;
      const transport=device.local?propsRef.current.workspaceTransport??localWorkroomTransport:communityWorkroomTransport(device.endpointId,device.windowsDeviceId);
      return ((request)=>{assertDeviceOwner(device);return transport(request);}) as typeof transport;}}:undefined,[mentionDevices,requester,snapshots,assertDeviceOwner]);
  const shown=snapshots.filter(snapshot=>filter==='all'||sessionDirectoryDeviceKey(snapshot.device)===filter);
  const timelineLocal=shown.find(snapshot=>snapshot.device.local);
  const totalRunning=snapshots.reduce((count,snapshot)=>count+snapshot.sessions.filter(session=>session.state==='running').length,0);
  const ended=snapshots.reduce((count,snapshot)=>count+snapshot.sessions.filter(session=>session.state==='exited').length,0);
  const refreshing=deviceLoading||snapshots.some(snapshot=>snapshot.loading);
  const attention=workroomAttentionCount(activity.sessions.values());
  const now=useMinuteClock(visible);
  const titles=useWorkroomSessionTitles(visible,snapshots.find(snapshot=>snapshot.device.local)?.sessions??[]);
  const previews=shown.some(snapshot=>snapshot.device.local)?workroomRequestPreviews():undefined;
  const directory=shown.map(snapshot=>({snapshot,groups:sessionDirectoryLiveGroups(snapshot,query,activity.sessions,titles,previews)}));
  // 「응답 필요」 is pinned above every device (only this Mac reports activity), so it is never below the fold or the dock.
  const needsAnswer=directory.flatMap(({snapshot,groups})=>snapshot.observedAt?(groups.find(group=>group.id==='needs-answer')?.rows??[]).map(row=>({snapshot,row})):[]);
  // The same liveness as the Workroom 「기기」 tabs: a Mac that missed its heartbeats says so before its list times out
  // (2026-10-31 click QA: 2호 here read 「확인 아직 확인하지 않음」, then a generic timeout). Still listed and refreshed.
  const stale=useMemo(()=>communityStaleDevices(devices,now),[devices,now]);
  // 「마지막 신호 N분 전」 for the devices that still answer (D-13): from the list and the clock this screen already has.
  const signals=useMemo(()=>communityDeviceSignals(devices,now),[devices,now]);
  const staleCount=Object.keys(stale).length;
  // #8: one hover card for every row on this screen; it reads what the rows already hold and asks nothing.
  const hover=useSessionHoverCards({placement:'below'});
  const rowHover:RowHover=(snapshot,row)=>hover.anchor(row.key,()=>sessionHoverCard(sessionDirectoryRowCard(snapshot,row,lastWorkroomTurnChanges(row.session.id)),{thisDevice:thisDevice()}));
  const onSavedSummary=useCallback((summary:{count:number;more:boolean;pending:number;loaded:boolean})=>setSavedSummary(summary),[]);
  // Seen = this window is visible and focused and its open dialog shows the session (critique item 29).
  useWorkroomSeen(activeSession?.id,visible&&viewOpen&&!!activeSnapshot?.device.local);

  return <section className="workroom-session-directory" data-testid="session-directory">
    <header className="session-directory-heading">
      <h2>세션</h2>
      <div className="session-directory-view-switch" role="tablist" aria-label="세션 보기">
        {([['devices','기기별'],['timeline','시간순']] as const).map(([id,label])=><button key={id} type="button" role="tab" id={`session-directory-view-${id}`} data-testid={`session-directory-view-${id}`} aria-selected={directoryView===id} aria-controls="session-directory-view-panel" tabIndex={directoryView===id?0:-1}
          onClick={()=>setDirectoryView(id)} onKeyDown={event=>{if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;event.preventDefault();const next=id==='devices'?'timeline':'devices';setDirectoryView(next);document.getElementById(`session-directory-view-${next}`)?.focus();}}>{label}</button>)}
      </div>
      <label className="session-directory-search"><Search size={16} aria-hidden="true"/><input aria-label="대화 세션 검색" placeholder="프로젝트, 제목, 요청 검색" value={query} onChange={event=>setQuery(event.target.value)}/></label>
      {snapshots.length>1&&<select aria-label="대화 세션 기기" value={filter} onChange={event=>setFilter(event.target.value)}><option value="all">모든 기기</option>{snapshots.map(snapshot=><option key={sessionDirectoryDeviceKey(snapshot.device)} value={sessionDirectoryDeviceKey(snapshot.device)}>{snapshot.device.label}{snapshot.device.local?' (이 기기)':''}{!snapshot.device.local&&stale[snapshot.device.endpointId]?' · 응답 없음':''}</option>)}</select>}
      <button type="button" className="session-directory-button" aria-label="대화 세션 새로고침" onClick={()=>refreshAll.current()}><RefreshCw size={15}/>{refreshing?'확인 중…':'새로고침'}</button>
      <WorkroomDeviceAccess projects={snapshots.find(snapshot=>snapshot.device.local)?.projects??[]}/>
      <button type="button" className="session-directory-button session-directory-button--primary" data-testid="session-directory-new" onClick={()=>{const snapshot=snapshots.find(item=>sessionDirectoryDeviceKey(item.device)===filter)??snapshots.find(item=>item.device.local);if(snapshot)openDraft(snapshot);}} disabled={!snapshots.length}><Plus size={16}/>새 세션</button>
    </header>
    <p className="session-directory-summary" data-testid="session-directory-summary">실행 중 {totalRunning}개{attention>0?` · 확인할 세션 ${attention}개`:''}{ended>0?` · 종료 ${ended}개`:''} · 조회 대상 기기 {snapshots.length}개</p>
    {directoryView==='devices'&&needsAnswer.length>0&&<section className="session-directory-attention session-directory-live-group" data-testid="session-directory-live-group" data-group="needs-answer" aria-label={`응답 필요 ${needsAnswer.length}개`}>
      <strong>응답 필요 {needsAnswer.length}</strong>
      <ul>{needsAnswer.map(({snapshot,row})=><li key={row.key}><SessionDirectoryRowButton snapshot={snapshot} row={row} opening={opening} now={now} hover={rowHover} onOpen={(session,newWindow)=>void openSession(snapshot,session,undefined,newWindow)}/></li>)}</ul>
    </section>}
    {(deviceError||limited)&&<p className="session-directory-notice" role="status">{deviceError?`기기 목록 확인 실패: ${deviceError} 마지막으로 확인한 목록을 유지합니다.`:`한 번에 ${SESSION_DIRECTORY_MAX_DEVICES}개 기기까지 표시합니다.`}</p>}
    {view&&!viewOpen&&activeSnapshot&&<button type="button" className="session-directory-button" data-testid="session-directory-resume-view" onClick={()=>setViewOpen(true)}>워크룸 다시 보기 · {activeSnapshot.device.label}</button>}
    {!!pendingEntries.length&&(()=>{
      // r5 (2026-12-01): one summary row — the count and the newest request's name and first line — so held requests no
      // longer push the sessions below the fold (8 identical rows did at 1280×800). The list opens on demand.
      const newest=pendingEntries[pendingEntries.length-1]!,preview=newest.entry.prompt?.split('\n').find(line=>line.trim())?.trim()??'',single=pendingEntries.length===1;
      return <section className="session-directory-pending" data-testid="session-directory-pending" aria-label="대기 중인 요청">
        <div className="session-directory-pending-head">
          <div className="session-directory-pending-summary"><strong>대기 중인 요청 {pendingEntries.length}개</strong><span data-testid="session-directory-pending-preview">{single?'':'가장 최근 · '}{newest.label}{preview&&preview!==newest.label?` — ${preview}`:''}</span></div>
          <div className="session-directory-pending-actions">
            {view&&<button type="button" className="session-directory-button" data-testid="session-directory-review-draft" onClick={()=>setViewOpen(true)}>작성 중 요청 확인</button>}
            {single
              ?<button type="button" className="session-directory-button" data-testid="session-directory-open-pending" disabled={draftDirty} onClick={()=>openPending(newest)}>대기 요청 열기</button>
              :<button type="button" className="session-directory-button" data-testid="session-directory-pending-toggle" aria-expanded={pendingOpen} aria-controls="session-directory-pending-list" onClick={()=>setPendingOpen(open=>!open)}>{pendingOpen?'접기':`${pendingEntries.length}개 모두 보기`}</button>}
          </div>
        </div>
        {draftDirty&&<p>작성 중인 요청을 전송하거나 비운 뒤 원하는 요청을 열어 주세요.</p>}
        {!single&&<ul id="session-directory-pending-list" hidden={!pendingOpen}>{pendingEntries.map(pending=><li key={pending.id}><span>{pending.label}</span><button type="button" className="session-directory-button" data-testid="session-directory-open-pending" disabled={draftDirty} onClick={()=>openPending(pending)}>대기 요청 열기</button></li>)}</ul>}
      </section>;
    })()}
    {notice&&<p className="session-directory-notice" role="status" data-testid="session-directory-notice">{notice}</p>}
    {!snapshots.length&&<p role="status">대화 세션을 불러오는 중…</p>}
    <div id="session-directory-view-panel" role="tabpanel" aria-labelledby={`session-directory-view-${directoryView}`} className="session-directory-view-panel">
    {/* 「시간순」 has this Mac's update-restart offer too (review B-1): one place per view — here at its top, in 기기별 above
        this Mac's live list. Shown where this Mac's rows are, as 기기별 shows it only in this Mac's section. */}
    {directoryView==='timeline'&&timelineLocal&&<WorkroomRestartBanner visible={visible} projects={timelineLocal.projects} onResumed={restartResumed(timelineLocal)}/>}
    {directoryView==='timeline'&&<SessionHistoryList visible={visible} snapshots={snapshots} filter={filter} query={query} activity={activity.sessions} titles={titles} opening={opening} now={now} stale={stale} communityInside={communityInside}
      onOpenLive={(snapshot,session,savedTitle,newWindow)=>openSession(snapshot,session,savedTitle,newWindow)} onRefreshDevice={key=>void inventory.current?.refreshDevice(key)} focusConversation={focusConversation} onFocusConsumed={onFocusConsumed}/>}
    {directoryView==='devices'&&directory.map(({snapshot,groups})=>{
      const key=sessionDirectoryDeviceKey(snapshot.device),lastSeen=snapshot.device.local?undefined:stale[snapshot.device.endpointId];
      // A failed refresh keeps the earlier list: older than five minutes, its 「확인」 says its age in the warning tone (no read).
      const observed=observedLine(snapshot.observedAt,now,observedLabel),signal=snapshot.device.local||lastSeen?undefined:signals[snapshot.device.endpointId];
      return <section key={key} className="session-directory-device" data-testid="session-directory-device" data-device-key={key} data-device-owner={snapshot.device.deviceId} data-stale={lastSeen?'true':undefined}>
        <header><h3><Monitor size={16} aria-hidden="true"/>{snapshot.device.label}{snapshot.device.local&&<small>이 기기</small>}{lastSeen&&<small data-testid="session-directory-device-stale">응답 없음 · {lastSeen}</small>}{signal&&<small data-testid="session-directory-device-signal">{signal}</small>}</h3><span data-testid="session-directory-device-observed" data-stale={observed.stale?'true':undefined}>{snapshot.loading?'확인 중 · ':''}{observed.text}</span></header>
        {lastSeen&&<p className="session-directory-notice" role="status" data-testid="session-directory-device-stale-note">{snapshot.device.label}이(가) 응답하지 않습니다({lastSeen}). 그 Mac이 잠들었거나 꺼졌을 수 있습니다 — 목록 확인이 시간 초과로 끝날 수 있습니다.</p>}
        {snapshot.error&&<p className="session-directory-notice" role="status">확인 실패: {snapshot.error}{snapshot.observedAt?' 이전 목록을 표시합니다.':''} <button type="button" className="session-directory-button" onClick={()=>void inventory.current?.refreshDevice(key)}>다시 확인</button></p>}
        {!snapshot.observedAt&&!snapshot.error&&<p role="status">프로젝트와 세션을 확인하고 있습니다…</p>}
        {/* Above the live list: the sessions an update (or a crash) ended, offered back once (w14). */}
        {snapshot.device.local&&<WorkroomRestartBanner visible={visible} projects={snapshot.projects} onResumed={restartResumed(snapshot)}/>}
        <SessionDirectoryLiveList snapshot={snapshot} query={query} all={groups} opening={opening} now={now} hover={rowHover} onOpen={(session,newWindow)=>void openSession(snapshot,session,undefined,newWindow)}/>
        {snapshot.device.local&&<ExternalSessionDirectory visible={visible} query={query}/>}
        {snapshot.device.local&&<details className="session-directory-saved" data-testid="session-directory-saved" open={savedOpen||!!savedSummary?.pending} onToggle={event=>setSavedOpen(event.currentTarget.open)}>
          <summary>저장된 대화{savedSummary?.loaded?` ${savedSummary.count}개${savedSummary.more?' 이상':''}`:''}{savedSummary?.pending?` · 결과 확인 ${savedSummary.pending}개`:''}</summary>
          <WorkroomConversationPanel visible={visible} query={query} projects={snapshot.projects} sessions={snapshot.sessions} onOpen={(session,title)=>openSession(snapshot,session,title)} onSummary={onSavedSummary}/>
        </details>}
        <SessionDirectoryStartList snapshot={snapshot} query={query} onStart={targetId=>openDraft(snapshot,{nonce:0,targetId})}/>
      </section>;
    })}
    </div>
    <details className="session-directory-help"><summary>세션 상태와 대화 저장 안내</summary><p className="session-directory-footnote">세션은 응답 필요 · 작업 중 · 완료 · 응답 멈춤 · 대기 · 실행 중 · 종료 순으로 보입니다. 「완료」는 AI의 대화 기록이 작업 끝을 알린 세션이고, 「응답 멈춤」은 화면이 조용해진 것만 본 세션입니다. 상태는 이 기기의 세션만 표시하며, 종료된 세션은 호스트가 정리할 때까지 「종료」에 남습니다. 창을 닫아도 실행은 계속되고, 앱 종료 후에는 저장된 대화에서 이어 열기를 검토할 수 있습니다.</p></details>
    {hover.card}
    {devices.length>0&&<CommunityChatPanel visible={visible} unread={unread} label={`함께 있는 대상 ${devices.length}개${staleCount?` · 응답 없음 ${staleCount}개`:''}`}/>}
    {view&&activeSnapshot&&<dialog ref={dialog} className="workroom-session-dialog" data-testid="session-directory-dialog" aria-label={`${activeSnapshot.device.label} 대화 창`} onCancel={event=>{if(event.target!==event.currentTarget)return;event.preventDefault();if(document.activeElement?.closest('[data-workroom-local-escape]'))return;closeView();}}>
      {(()=>{
        const savedTitle=activeSession?.id===view.entry.sessionId&&view.savedTitle?view.savedTitle:'';
        const close=<button type="button" className="session-directory-button" data-testid="session-directory-dialog-close" aria-label="대화 창 닫기" onClick={closeView}><X size={18}/></button>;
        // A disconnected device disables the panel's fieldset, which would disable a close button portalled into it. A
        // draft view (an incoming request for a project, no session yet) keeps the dialog's bar: it names that project.
        // The panel's own active session decides, not `view.entry.sessionId`: a draft view that has since started its
        // session has a session header too, and must not show it under a second bar (wr-type fix, 2026-12-01).
        if(headerSlot&&deskPointer&&viewConnected&&!!activeSession)return createPortal(<span className="workroom-session-dialog-headbar" data-testid="session-directory-dialog-headbar">
          {savedTitle&&<span className="workroom-session-dialog-saved" title={savedTitle}>{savedTitle}</span>}
          <span className="workroom-session-dialog-device">{activeSnapshot.device.label}</span>{close}</span>,headerSlot);
        return <header className="workroom-session-dialog-header"><div><strong>{savedTitle||activeSession?.label||activeSnapshot.projects.find(project=>project.targetId===view.entry.targetId)?.label||'대화 세션'}</strong><span>{activeSnapshot.device.label}</span></div>{close}</header>;
      })()}
      {view.notice&&<p className="session-directory-notice" role="status">{view.notice}</p>}
      {!viewConnected&&<p className="session-directory-notice" role="status">이 기기가 현재 커뮤니티 연결 목록에 없습니다. 작성한 요청은 보존했습니다. 다시 연결되면 같은 대화를 이어갈 수 있습니다.</p>}
      <div className="workroom-session-dialog-content"><fieldset className="session-directory-view-controls" disabled={!viewConnected}><AiTerminalPanel key={`${view.key}:${view.deviceId}`} {...props} restartBanner={undefined} popout mainWindow visible={visible&&viewOpen&&viewConnected} projects={activeSnapshot.projects} entry={view.entry} sessionScope={`directory:${activeSnapshot.device.local?'local':activeSnapshot.device.deviceId}`} transport={activeTransport} workspaceTransport={activeWorkspaceTransport} remote={!activeSnapshot.device.local} slowPolling={!activeSnapshot.device.local} bypassUnavailable={activeSnapshot.device.local?props.bypassUnavailable:COMMUNITY_BYPASS_UNAVAILABLE} opsTargetId={activeSnapshot.opsTargetId??undefined} deviceName={activeSnapshot.device.label} communityMention={communityMention} onDraftStateChange={onDraftStateChange} onActiveSessionChange={onActiveSessionChange} onManageProject={activeSnapshot.device.local?props.onManageProject:undefined} onWhatISaid={activeSnapshot.device.local?props.onWhatISaid:undefined} onRememberSession={activeSnapshot.device.local?props.onRememberSession:undefined} headerSlot={setHeaderSlot}/></fieldset></div>
    </dialog>}
  </section>;
}
