import React,{memo,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {RequestLadderView} from './RequestLadderView';
import {Armchair,BellRing,Bot,CalendarClock,Monitor,NotebookPen,Plus,Send,Users} from 'lucide-react';
import {communityControlRequest,listCommunityControlDevices,type CommunityControlDevices} from './agentDialogueControlClient';
import {manageAgentDialogue} from './AgentDialoguePanel';
import {CommunityDeviceRegistration} from './CommunityDeviceRegistration';
import {isWindowsClient} from './clientPlatform';
import {isTauri} from './lib/env';
import {OpenMacScreenButton} from './OpenMacScreenButton';
import {agentstozRooms,deviceRoomKey,knownRoomDevices,platformName,ROOM_ALL,ROOM_BOTS,ROOM_CEO,ROOM_CREATE_BOT,ROOM_SELF,roomRestartBanner,type AgentstozRoom,type RoomSteps} from './agentstozRooms';
import {WINDOWS_OPS_DOT_BADGE_LINE} from './windowsOpsReceiver';
import {listenAgentstozRoomSwitch,requestAgentstozRoomsAction} from './agentstozRoomsWindow';
import {communityDeviceLabel,communityDeviceShortName} from './workroomDeviceLabel';
import {communityDeviceNotMac} from './communityDevicePlatform';
import {REMOTE_COMMUNITY_ASK_HINT} from './remoteCommunityAsks';
import {applyMention,mentionSuggestions,routePreview,routeRoomPost,type RoomPostMode,type RoomRoute,type RoomSenior,type RouterDevice,withSeats} from './agentstozRoomRouter';
import {normalizeCommunitySeatReply,seniorPostText,type CommunitySeat} from './communitySeniorLease';
import {createPageFollower,createReadOrder,deviceRoomOlder,deviceRoomPollRound,fanoutDeviceView,fanoutSkipCanAsk,fanoutView,HALL_FANOUT_LIMIT,hallOlder,hallPollRound,hallTimeline,
  BOT_ACTIVITY_LABEL,botAvatar,chatMinePreview,deviceChatTurn,ledgerReplyPage,receivedView,ROOM_CHAT_MS,ROOM_DEVICE_PAGE,ROOM_DEVICE_PAGE_MAX,ROOM_DEVICES_MS,ROOM_FANOUT_MAX_BYTES,ROOM_FANOUT_MAX_DEVICES,ROOM_POLL_MID_MS,ROOM_POLL_MS,roomTime,
  sendIdFor,startRoomPoll,type PendingSend,type RoomOlder,type RowTone,roomContinuation,roomContinueTurns,roomMineText} from './agentstozRoomsTimeline';
import {normalizeOpsReceived,type OpsReceivedRequest} from './opsReceivedModel';
import type {OpsSentFanout,OpsSentLedgerPage,OpsSentRequest} from './opsSentLedgerModel';
import {opsSentSettled} from './opsSentLedgerModel';
import {OPS_REQUEST_MAX_TEXT_BYTES,opsRequestText} from './opsRequestProtocol';
import {COMMUNITY_KIND_LABEL,communityMessagePreview} from './communityMessageView';
import {announcementErrorText,confirmCommunityAnnouncement,readCommunityAnnouncements,sendCommunityAnnouncement,useReconnectKey,
  type PendingAnnouncement,type SentAnnouncement} from './CommunityAnnouncements';
import {announcementRefusal,announcementSendId,readUnresolvedAnnouncementSend,writeUnresolvedAnnouncementSend,
  type UnresolvedAnnouncementSend} from './communityAnnouncementContract';
import {AGENT_DIALOGUE_MAX_BODY_BYTES} from './agentDialogueContract';
import {LOCAL_COMMUNITY_MESSAGE_LIMIT,LOCAL_COMMUNITY_TEXT_LIMIT,mergeRemoteCommunityMessages,normalizeRemoteCommunityState,
  type RemoteCommunityState} from './remoteCommunity';
import {OpsRequestThreads} from './OpsRoomThreads';
import {RoomPendingQuestions} from './RoomPendingQuestions';
import {CeoProfilePane} from './CeoProfilePane';
import {CommunitySeatsPane} from './CommunitySeatsPane';
import {singleFlight} from './singleFlight';
import {AgentsToZBotChatApp,botRequest} from './AgentsToZBotChatApp';
import {needsMeItems,type NeedsMeBot,type NeedsMeItem,type NeedsMeOpen} from './agentstozNeedsMe';
import {BOT_ID_PATTERN} from './agentstozBotContract';
/** 「자리·선임」: not a room, a pane like 「선임 프로필」 (src/CommunitySeatsPane.tsx). */
const ROOM_SEATS='seats';
/** 「확인 필요」: not a room, the list of what waits for the person (src/agentstozNeedsMe.ts). Mac window only. */
const ROOM_NEEDS='needs-me';
import {opsRoomThreadAutoRows,opsRoomThreadLinksMayGrow} from './opsRoomThreadModel';
import './AgentsToZRoomsApp.css';

/**
 * 「아젠투지 대화」 (2026-11-07: 「아젠투지1호,2호,3호 각각방, 전체방 있는식으로」).
 *
 * 전체방 shows community history, announcements and this Mac's 「모든 OPS에 묻기」 cards; each device has its own room with what this Mac
 * asked it; 「이 기기」 shows what other devices gave this Mac, beside the way to its own OPS workroom. Rooms come from the community device list on every
 * read (src/agentstozRooms.ts), so a device that joins later gets its room by itself, and a Windows PC reads 「작업은 아직 못 받음」
 * with the reason this Mac saw and the steps that open it.
 *
 * What a room shows comes from this Mac's encrypted sending ledger (src/opsSentLedger.ts), so it survives closing the
 * window. Every action a row offers keeps its ID; the only way to make a new ID is the composer with new text.
 */
const KNOWN_KEY='agentstoz:rooms-known:v1',SELF_KEY='agentstoz:rooms-self:v1';
const CHAT_LIMITS={messages:LOCAL_COMMUNITY_MESSAGE_LIMIT,text:LOCAL_COMMUNITY_TEXT_LIMIT};
const EMPTY_PAGE:OpsSentLedgerPage={requests:[],fanouts:[]};
const bytesOf=(value:string)=>new TextEncoder().encode(value).length;
const errorText=(e:unknown)=>e instanceof Error?e.message:String(e);
const errorOutcome=(e:unknown)=>typeof (e as {outcome?:unknown})?.outcome==='string'?(e as {outcome:string}).outcome:'';

function readKnown():Set<string>|null{
  try{const v=JSON.parse(localStorage.getItem(KNOWN_KEY)??'null');return Array.isArray(v)?new Set(v.filter((x:unknown)=>typeof x==='string').slice(-256)):null;}catch{return null;}
}
function writeKnown(known:ReadonlySet<string>){try{localStorage.setItem(KNOWN_KEY,JSON.stringify([...known].slice(-256)));}catch{/* Only the 「새 기기」 mark depends on it. */}}
/** This Mac's community name, last read in 전체방, so a window opened straight into a device room can still say it. */
function readSelfName(){try{const v=localStorage.getItem(SELF_KEY);return typeof v==='string'?v.slice(0,120):'';}catch{return '';}}
function writeSelfName(name:string){try{localStorage.setItem(SELF_KEY,name.slice(0,120));}catch{/* Only the 「이 기기」 label depends on it. */}}

const opsAction=(request:Record<string,unknown>)=>communityControlRequest({operation:'ops-action',request});
const submitRoomTask=(endpointId:string,expectedDeviceId:string,requestId:string,text:string)=>
  communityControlRequest({operation:'ops-action',expectedDeviceId,request:{operation:'submit',endpointId,requestId,text}});
/**
 * One page of this Mac's sending ledger. The room list reads `summary` rows (counts, names, phases); a room reads full
 * rows of its own kind only. The sidecar keeps every page within the app proxy's 1 MiB cap and says `more` when it
 * left older rows out (src/opsSentLedger.ts `page`).
 */
type LedgerQuery={deviceId?:string;limit?:number;kind?:'request'|'fanout';summary?:true};
type LedgerPage=OpsSentLedgerPage&{more:boolean;rev:string|null};
/**
 * With the `rev` of the page already shown, an unchanged page comes back as `null`: the sidecar answers it from row
 * identities alone (about 100 bytes, nothing decrypted) instead of the whole page every 5 s.
 */
async function readLedger(query:LedgerQuery,rev:string|null=null):Promise<LedgerPage|null>{
  return ledgerReplyPage(await communityControlRequest({operation:'ops-ledger',...query,...(rev?{rev}:{})}),rev);
}
/** 전체방 opens on the room's last 40 lines. Its full fan-out rows (each device's answer, HALL_FANOUT_LIMIT) are read apart from the room list's summaries. */
const HALL_FIRST_READ_LINES=40;
/** This Mac's receiving ledger, for its own room. */
/** Like readLedger: with the `rev` of the rows shown, an unchanged page comes back as `null`. */
async function readReceived(rev:string|null=null):Promise<{rows:OpsReceivedRequest[];more:boolean;rev:string|null}|null>{
  const reply=await communityControlRequest({operation:'ops-received',...(rev?{rev}:{})});
  const next=typeof reply.rev==='string'?reply.rev:null;
  if(reply.unchanged===true&&rev!==null&&next===rev)return null;
  return {rows:normalizeOpsReceived(reply),more:reply.more===true,rev:next};
}

/**
 * The bots' own lists for 「확인 필요」, through the same local route the bot chat window reads (127.0.0.1:3001
 * `/api/control-profile/bots`): the bot list, then each bot's conversations and routines. Read only.
 */
const NEEDS_ME_BOTS_MAX=8;
const plainRecord=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
async function readNeedsMeBots():Promise<{bots:NeedsMeBot[];problem:string}>{
  const list=await botRequest();
  const bots=(Array.isArray(list?.bots)?list.bots:[]).filter((b:unknown)=>plainRecord(b)&&typeof b.botId==='string'&&BOT_ID_PATTERN.test(b.botId))
    .slice(0,NEEDS_ME_BOTS_MAX) as {botId:string;name?:unknown}[];
  const read=await Promise.allSettled(bots.map(async(b):Promise<NeedsMeBot>=>{
    const [c,r]=await Promise.all([botRequest({action:'conversations',bot:{botId:b.botId}}),botRequest({action:'routines',bot:{botId:b.botId}})]);
    return {botId:b.botId,name:typeof b.name==='string'&&b.name.trim()?b.name.trim():'아젠투지봇',
      conversations:(Array.isArray(c?.conversations)?c.conversations:[]).filter((x:unknown)=>plainRecord(x)&&typeof x.id==='string'&&typeof x.state==='string'&&typeof x.updatedAt==='string'),
      routines:(Array.isArray(r?.routines)?r.routines:[]).filter((x:unknown)=>plainRecord(x)&&typeof x.id==='string'&&typeof x.state==='string'&&Number.isSafeInteger(x.updatedAt))};
  }));
  const failed=read.find((x):x is PromiseRejectedResult=>x.status==='rejected');
  return {bots:read.flatMap(x=>x.status==='fulfilled'?[x.value]:[]),problem:failed?`일부 봇의 대화·루틴을 읽지 못했습니다. ${errorText(failed.reason)}`:''};
}

const pageVisible=()=>typeof document==='undefined'||document.visibilityState==='visible';
function usePageVisible(){
  const [visible,setVisible]=useState(pageVisible);
  useEffect(()=>{const on=()=>setVisible(pageVisible());document.addEventListener('visibilitychange',on);return()=>document.removeEventListener('visibilitychange',on);},[]);
  return visible;
}
/**
 * Runs `task` now and every `ms` while enabled (the window visible), through startRoomPoll: never overlaps itself, backs
 * off on failure, and starts over when the window becomes visible again. Every loop of this window is one of these.
 */
function usePoll(task:()=>Promise<boolean|void>,ms:number,enabled:boolean,key:unknown=null){
  const ref=useRef(task);ref.current=task;
  useEffect(()=>enabled?startRoomPoll(()=>ref.current(),ms):undefined,[enabled,ms,key]);
}
function useAlive(){const alive=useRef(true);useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);return alive;}
/** One read order per room (createReadOrder): an older answer never replaces a newer one on screen. */
function useReadOrder(){return useMemo(createReadOrder,[]);}
function useNow(ms:number){const [now,setNow]=useState(()=>Date.now());useEffect(()=>{const t=setInterval(()=>setNow(Date.now()),ms);return()=>clearInterval(t);},[ms]);return now;}

/** Kept by the window while rooms unmount. Only the composer subscribes while typing. */
class RoomDraft {
  private value = {text:'', sending:false};
  private revision = 0;
  private delivery: {id:string;revision:number;problem:string}|null = null;
  private listeners = new Set<()=>void>();

  snapshot = () => this.value;
  deliveryIssue = () => this.delivery?.problem ?? '';
  subscribe = (listener:()=>void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private publish(text:string, sending:boolean) {
    this.value = {text, sending};
    this.notify();
  }
  private notify() {
    for (const listener of this.listeners) listener();
  }
  write(text:string) {
    this.revision++;
    this.publish(text, this.value.sending);
  }
  trackDelivery(id:string) {
    const priorIssue = this.deliveryIssue();
    this.delivery = {id,revision:this.revision,problem:''};
    if(priorIssue)this.notify();
  }
  markDeliveryUnconfirmed(id:string,problem:string) {
    if(this.delivery?.id!==id)return;
    this.delivery.problem=problem;
    this.notify();
  }
  finishDelivery(id:string,accepted:boolean) {
    const delivery=this.delivery;
    if(delivery?.id!==id)return;
    this.delivery=null;
    if(accepted&&delivery.revision===this.revision&&this.value.text)this.write('');
    else if(delivery.problem)this.notify();
  }
  async send(onSend:(text:string)=>Promise<boolean>) {
    if (this.value.sending) return;
    const {text} = this.value;
    const revision = this.revision;
    this.publish(text, true);
    let sent = false;
    try { sent = await onSend(text); }
    finally { this.publish(sent && revision===this.revision ? '' : this.value.text, false); }
  }
}

function RoomSendError({record,error,testId}:{record:RoomDraft;error:string;testId:string}){
  const deliveryIssue=useSyncExternalStore(record.subscribe,record.deliveryIssue,record.deliveryIssue);
  const message=error||deliveryIssue;
  return message?<p className="rooms-hint rooms-hint--error rooms-view__error" role="alert" data-testid={testId}>{message}</p>:null;
}

class DeviceRoomDraft extends RoomDraft {
  carry = true;
  pending:PendingSend|null = null;
  frozen:PendingSend|null = null;
}
type AddressedRoomPost=Extract<RoomRoute,{ok:true}>;
class HallRoomDraft extends RoomDraft {
  mode:RoomPostMode = 'ask';
  pendingAsk:PendingSend|null = null;
  pendingTask:PendingSend|null = null;
  pendingSelf:PendingSend|null = null;
  retry:{text:string;route:AddressedRoomPost;requestId:string}|null = null;
  pendingFor(route:AddressedRoomPost){
    if(route.senior?.kind==='self')return this.pendingSelf;
    return route.senior||route.mode==='task'?this.pendingTask:this.pendingAsk;
  }
  retryRoute(text:string,mode:RoomPostMode){
    const retry=this.retry;
    return retry?.text===text.trim()&&retry.route.mode===mode&&this.pendingFor(retry.route)?.id===retry.requestId
      ?retry.route:null;
  }
}

/** 전체방's composer help (P2): who the draft goes to, and the mention being typed. */
export interface ComposerHelp {preview:string|null;error:boolean;suggestions:{label:string;value:string}[];apply:(draft:string,value:string)=>string}
const RoomComposer=memo(function RoomComposer({record,label,placeholder,maxBytes,busy,disabled,sendLabel,onSend,onComposing,testid,help,children}:{
  record:RoomDraft;label:string;placeholder:string;maxBytes:number;busy:boolean;disabled:boolean;sendLabel:string;testid:string;
  onSend:(text:string)=>Promise<boolean>;onComposing?:(active:boolean)=>void;help?:(draft:string)=>ComposerHelp;children?:React.ReactNode;
}){
  const {text:draft,sending}=useSyncExternalStore(record.subscribe,record.snapshot,record.snapshot);
  const submitting=busy||sending;
  const hint=help?.(draft)??null;
  const bytes=bytesOf(draft),over=bytes>maxBytes;
  const submit=()=>{if(submitting||disabled||over||!draft.trim())return;void record.send(onSend);};
  return <div className="rooms-composer" data-testid={testid}>
    <textarea aria-label={label} placeholder={placeholder} rows={3} value={draft} disabled={disabled} data-testid={testid+'-draft'}
      onCompositionStart={()=>onComposing?.(true)} onCompositionEnd={()=>onComposing?.(false)}
      onChange={event=>record.write(event.target.value)}
      onKeyDown={event=>{if(event.key==='Enter'&&(event.metaKey||event.ctrlKey)&&!event.nativeEvent.isComposing){event.preventDefault();submit();}}}/>
    {hint&&hint.suggestions.length>0&&<div className="rooms-mentions" role="listbox" aria-label="부를 기기" data-testid={testid+'-mentions'}>
      {hint.suggestions.map(s=><button key={s.value} type="button" role="option" aria-selected={false} className="rooms-chip rooms-mention" data-testid={testid+'-mention'}
        onClick={()=>record.write(hint.apply(record.snapshot().text,s.value))}>@{s.label}</button>)}</div>}
    {hint?.preview&&<p className={`rooms-composer__route${hint.error?' rooms-composer__route--error':''}`} data-testid={testid+'-route'}>{hint.preview}</p>}
    <div className="rooms-composer__bar">
      {children}
      {/* Bytes, not characters: one Korean character is three bytes. */}
      <span className={`rooms-composer__bytes${over?' rooms-composer__bytes--over':''}`} data-testid={testid+'-bytes'} hidden={bytes<=maxBytes*0.8}>
        {bytes.toLocaleString('ko-KR')} / {maxBytes.toLocaleString('ko-KR')}바이트{over?' · 너무 깁니다':''}</span>
      <span className="rooms-composer__hint">⌘↩ 보내기</span>
      <button type="button" className="rooms-button rooms-button--primary" data-testid={testid+'-send'} disabled={submitting||disabled||over||!draft.trim()} onClick={submit}>
        <Send size={14} aria-hidden/>{submitting?'보내는 중…':sendLabel}</button>
    </div>
  </div>;
});

function Tone({tone,children}:{tone:RowTone;children:React.ReactNode}){return <span className={`rooms-tone rooms-tone--${tone}`}>{children}</span>;}

function RoomTimeline({testId,children}:{testId:string;children:React.ReactNode}){
  const list=useRef<HTMLOListElement>(null);
  const followNewest=useRef(true);
  const reading=useRef<{row:Element;offset:number}|null>(null);
  const [atNewest,setAtNewest]=useState(true);
  useLayoutEffect(()=>{
    const view=list.current;
    if(!view)return;
    if(followNewest.current){
      view.scrollTop=view.scrollHeight;
      return;
    }
    const anchor=reading.current;
    if(anchor?.row.parentElement===view){
      const shift=anchor.row.getBoundingClientRect().top-view.getBoundingClientRect().top-anchor.offset;
      if(Math.abs(shift)>=1)view.scrollTop+=shift;
    }
  },[children]);
  const onScroll=(event:React.UIEvent<HTMLOListElement>)=>{
    const view=event.currentTarget;
    const nearNewest=view.scrollHeight-view.scrollTop-view.clientHeight<=24;
    followNewest.current=nearNewest;
    setAtNewest(nearNewest);
    if(nearNewest){reading.current=null;return;}
    const top=view.getBoundingClientRect().top;
    const row=Array.from(view.children).find(child=>child.classList.contains('rooms-row')&&child.getBoundingClientRect().bottom>top);
    reading.current=row?{row,offset:row.getBoundingClientRect().top-top}:null;
  };
  const goToNewest=()=>{
    const view=list.current;
    if(!view)return;
    followNewest.current=true;reading.current=null;setAtNewest(true);
    view.scrollTop=view.scrollHeight;
    view.focus({preventScroll:true});
  };
  return <div className="rooms-timeline-frame">
    <ol ref={list} className="rooms-timeline" data-testid={testId} tabIndex={0} aria-label="대화 기록" aria-live="polite" onScroll={onScroll}>
      {children}
    </ol>
    {!atNewest&&<button type="button" className="rooms-button rooms-timeline-jump" onClick={goToNewest}>최신 대화로 이동</button>}
  </div>;
}

export function AgentsToZRoomsApp({initialRoom}:{initialRoom:string}){
  const visible=usePageVisible(),now=useNow(30_000);
  const [roomKey,setRoomKey]=useState(initialRoom);
  const [botOpenRevision,setBotOpenRevision]=useState(0);
  const [hallDraft]=useState(()=>new HallRoomDraft());
  const [announcementDraft]=useState(()=>new RoomDraft());
  const [deviceDrafts]=useState(()=>new Map<string,DeviceRoomDraft>());
  const [adding,setAdding]=useState(false);
  const [devices,setDevices]=useState<CommunityControlDevices|null>(null),[devicesError,setDevicesError]=useState('');
  const [retryingDevices,setRetryingDevices]=useState(false);
  const [overview,setOverview]=useState<OpsSentLedgerPage>(EMPTY_PAGE),[ledgerError,setLedgerError]=useState('');
  const [known,setKnown]=useState<Set<string>|null>(()=>readKnown());
  const [selfName,setSelfName]=useState(readSelfName);
  const selfPlatform=isWindowsClient()?'win32':null;
  // 「확인 필요」: the bots' lists (the ledger part is the room list's own summaries), and where an item asked to go.
  const [needsBots,setNeedsBots]=useState<NeedsMeBot[]|null>(null),[needsBotsError,setNeedsBotsError]=useState('');
  const [focus,setFocus]=useState<{open:NeedsMeOpen;revision:number}|null>(null);
  const [botFocus,setBotFocus]=useState<{conversationId:string|null;routines:boolean;revision:number}|null>(null);
  useEffect(()=>{document.title='아젠투지 대화';},[]);
  useEffect(()=>listenAgentstozRoomSwitch(room=>{
    setAdding(false);
    setRoomKey(current=>room===ROOM_BOTS&&BOT_ID_PATTERN.test(current)?current:room);
    if(BOT_ID_PATTERN.test(room))setBotOpenRevision(revision=>revision+1);
  }),[]);

  // A device-room retry shares the device read already in flight from the background poll.
  const loadDevices=useMemo(()=>singleFlight(async()=>{
    try{
      const next=await listCommunityControlDevices();
      setDevices(prior=>JSON.stringify(prior)===JSON.stringify(next)?prior:next);setDevicesError('');
      // The first listing ever is the baseline: nothing is 「새 기기」 until a later listing brings one.
      setKnown(prior=>{if(prior)return prior;const first=knownRoomDevices(next.devices,null);writeKnown(first);return first;});
      return true;
    }catch(e){setDevicesError(errorText(e));return false;}
  }),[]);
  const retryDevices=useCallback(async()=>{
    setRetryingDevices(true);
    try{await loadDevices();}
    finally{setRetryingDevices(false);}
  },[loadDevices]);
  // Read by its own poll and after every action in a room: the two can overlap, so answers are taken in start order only.
  const loadOverview=useMemo(()=>createPageFollower<OpsSentLedgerPage>(async rev=>{
    const read=await readLedger({summary:true,limit:200},rev);return read&&{page:{requests:read.requests,fanouts:read.fanouts},rev:read.rev};
  },{page:page=>setOverview(prior=>JSON.stringify(prior)===JSON.stringify(page)?prior:page),ok:()=>setLedgerError(''),fail:e=>setLedgerError(errorText(e))}),[]);
  usePoll(loadDevices,ROOM_DEVICES_MS,visible);
  usePoll(loadOverview,ROOM_POLL_MS,visible);
  usePoll(async()=>{
    try{const read=await readNeedsMeBots();setNeedsBots(prior=>JSON.stringify(prior)===JSON.stringify(read.bots)?prior:read.bots);setNeedsBotsError(read.problem);return !read.problem;}
    catch(e){setNeedsBotsError(errorText(e));return false;}
  },ROOM_POLL_MID_MS,visible);

  const rooms=useMemo(()=>agentstozRooms({selfName,selfPlatform,devices:devices?.devices??[],sent:overview.requests,fanouts:overview.fanouts,
    unread:devices?.unread,known,now}),[selfName,selfPlatform,devices,overview,known,now]);
  const room=rooms.find(r=>r.key===roomKey)??null;
  const presentDevices=useMemo(()=>new Set(rooms.flatMap(r=>r.kind==='device'&&r.status!=='left'&&r.deviceId?[r.deviceId]:[])),[rooms]);
  const needs=useMemo(()=>needsMeItems({requests:overview.requests,fanouts:overview.fanouts,bots:needsBots??[],presentDevices,now}),[overview,needsBots,presentDevices,now]);
  const botId=BOT_ID_PATTERN.test(roomKey)?roomKey:null;
  const showBots=!adding&&(botId!==null||roomKey===ROOM_BOTS||roomKey===ROOM_CREATE_BOT);
  const showsRoomStatus=!adding&&!showBots&&!room&&roomKey!==ROOM_CEO&&roomKey!==ROOM_SEATS&&roomKey!==ROOM_NEEDS;
  // Opening a device's room is what clears its 「새 기기」 mark.
  useEffect(()=>{
    if(!room?.deviceId||!room.isNew)return;
    setKnown(prior=>{const next=new Set(prior??[]);next.add(room.deviceId!);writeKnown(next);return next;});
  },[room?.deviceId,room?.isNew]);
  const rememberSelfName=useCallback((name:string)=>{setSelfName(prior=>{if(prior!==name)writeSelfName(name);return name;});},[]);
  // A room opened any other way forgets where 「확인 필요」 pointed, so coming back to it later does not jump again.
  const open=(key:string)=>{setAdding(false);setFocus(null);setRoomKey(key);};
  // An item only opens the place where the person acts; it never checks, resends or answers anything itself.
  const openNeed=(item:NeedsMeItem)=>{
    const target=item.open;
    if(target.kind==='conversation'||target.kind==='routine'){
      setBotFocus(prior=>({conversationId:target.kind==='conversation'?target.conversationId:null,routines:target.kind==='routine',revision:(prior?.revision??0)+1}));
      open(target.botId);return;
    }
    setAdding(false);setFocus(prior=>({open:target,revision:(prior?.revision??0)+1}));
    setRoomKey(target.kind==='request'?deviceRoomKey(target.deviceId):ROOM_ALL);
  };
  const focusRequest=(deviceId:string|undefined)=>focus?.open.kind==='request'&&focus.open.deviceId===deviceId?{id:focus.open.requestId,revision:focus.revision}:null;
  const focusFanout=focus?.open.kind==='fanout'?{id:focus.open.fanoutId,revision:focus.revision}:null;
  const present=rooms.filter(r=>r.status!=='left'),left=rooms.filter(r=>r.status==='left');

  return <AgentsToZBotChatApp initialBot={botId??'none'} rooms={{
    active:showBots,creating:!adding&&roomKey===ROOM_CREATE_BOT,openRevision:botOpenRevision,botId,onOpen:open,onCreate:()=>open(ROOM_CREATE_BOT),focus:botFocus,
    render:(botList,botChat)=><div className="rooms-app" data-testid="rooms-app">
    <nav className="rooms-list" aria-label="방 목록" data-testid="rooms-list">
      <header className="rooms-list__head"><h1>아젠투지 대화</h1>
        {devices&&!devices.inside&&<p className="rooms-hint" data-testid="rooms-outside">이 기기가 커뮤니티에 입장하지 않았습니다. 「커뮤니티 입장·승인」(아젠투지 설정 옆)에서 입장하면 기기별 방이 생깁니다.</p>}
        {devicesError&&!showsRoomStatus&&<p className="rooms-hint rooms-hint--error" role="alert" data-testid="rooms-devices-error">기기 목록을 받지 못했습니다. {devicesError}</p>}
      </header>
      <button type="button" className="rooms-item rooms-item--needs" data-testid="rooms-open-needs" aria-current={!adding&&roomKey===ROOM_NEEDS?'page':undefined}
        data-count={needs.length} onClick={()=>open(ROOM_NEEDS)}>
        <BellRing size={15} aria-hidden className="rooms-item__icon"/><span className="rooms-item__body"><span className="rooms-item__name">확인 필요</span></span>
        {needs.length>0&&<span className="rooms-chip rooms-chip--needs" data-testid="rooms-needs-count" aria-label={`확인 필요 ${needs.length}건`}>{needs.length}</span>}
      </button>
      <ul className="rooms-list__items">{present.map(r=><RoomItem key={r.key} room={r} selected={!adding&&r.key===roomKey} onOpen={open}>
        {r.kind==='self'&&<div className="rooms-local-bots" data-testid="rooms-local-bots">{botList}</div>}
      </RoomItem>)}</ul>
      {left.length>0&&<><p className="rooms-list__section">목록에 없는 기기</p>
        <ul className="rooms-list__items">{left.map(r=><RoomItem key={r.key} room={r} selected={!adding&&r.key===roomKey} onOpen={open}/>)}</ul></>}
      <button type="button" className="rooms-item" data-testid="rooms-open-ceo-profile" aria-current={!adding&&roomKey===ROOM_CEO?'page':undefined} onClick={()=>open(ROOM_CEO)}>
        <NotebookPen size={15} aria-hidden className="rooms-item__icon"/>선임 프로필
      </button>
      <button type="button" className="rooms-item" data-testid="rooms-open-seats" aria-current={!adding&&roomKey===ROOM_SEATS?'page':undefined} onClick={()=>open(ROOM_SEATS)}>
        <Armchair size={15} aria-hidden className="rooms-item__icon"/>자리·선임
      </button>
      <button type="button" className="rooms-button rooms-list__add" data-testid="rooms-add-device" aria-pressed={adding} onClick={()=>setAdding(true)}>
        <Plus size={14} aria-hidden/>기기 추가</button>
    </nav>
    <main className="rooms-view" data-testid="rooms-view">
      {devices?.restart&&<p className="rooms-hint rooms-hint--error rooms-view__banner" role="alert" data-testid="rooms-restart-needed">{roomRestartBanner(devices.restart)}</p>}
      {ledgerError&&<p className="rooms-hint rooms-hint--error rooms-view__banner" role="alert" data-testid="rooms-ledger-error">보낸 기록을 읽지 못했습니다. {ledgerError}</p>}
      {showBots?botChat
        :adding?<AddDevicePane devices={devices}/>
        :roomKey===ROOM_NEEDS?<NeedsMePane items={needs} botsRead={needsBots!==null} botsError={needsBotsError} onOpen={openNeed}/>
        :roomKey===ROOM_CEO?<CeoProfilePane/>
        :roomKey===ROOM_SEATS?<CommunitySeatsPane devices={devices} selfName={selfName} selfPlatform={selfPlatform}/>
        :!room?<MissingRoom loading={!devices&&!devicesError} error={devicesError} retrying={retryingDevices}
          onRetry={()=>void retryDevices()} onAll={()=>open(ROOM_ALL)}/>
        :room.kind==='all'?<HallRoom draft={hallDraft} announcementDraft={announcementDraft} room={room} rooms={rooms} overview={overview.fanouts} inside={devices?.inside??null} visible={visible} now={now} focus={focusFanout}
          onLedgerChange={async()=>{await loadOverview();}} onSelfName={rememberSelfName} onOpenRoom={open}/>
        :room.kind==='self'?<SelfRoom room={room} visible={visible}/>
        :<DeviceRoom key={room.key} drafts={deviceDrafts} room={room} visible={visible} focus={focusRequest(room.deviceId)} onLedgerChange={async()=>{await loadOverview();}}/>}
    </main>
  </div>}}/>;
}

function RoomItem({room,selected,onOpen,children}:{room:AgentstozRoom;selected:boolean;onOpen:(key:string)=>void;children?:React.ReactNode}){
  const Icon=room.kind==='all'?Users:Monitor;
  const avatar=room.kind==='device'&&room.deviceId?botAvatar(communityDeviceShortName(room.name),room.deviceId):room.kind==='self'&&room.badge?botAvatar(communityDeviceShortName(room.name),'self'):null;
  return <li><button type="button" className="rooms-item" aria-current={selected?'page':undefined} data-testid="rooms-item" data-room={room.key}
    data-status={room.status??room.kind} data-activity={room.activity} onClick={()=>onOpen(room.key)}>
    {avatar?<span className={`rooms-avatar rooms-avatar--${avatar.hue}`} aria-hidden data-testid="rooms-item-avatar">{avatar.letter}
      {room.activity&&<span className={`rooms-dot rooms-dot--${room.activity}`}/>}</span>
      :<Icon size={15} aria-hidden className="rooms-item__icon"/>}
    <span className="rooms-item__body">
      <span className="rooms-item__name">{room.name}</span>
      {room.activity&&room.activity!=='idle'&&room.status!=='preparing'&&room.status!=='left'&&<span className="rooms-item__meta" data-testid="rooms-item-activity">{BOT_ACTIVITY_LABEL[room.activity]}</span>}
      {(room.badge||room.quiet||room.twin)&&<span className="rooms-item__meta">{room.badge&&<span className="rooms-badge" data-testid="rooms-item-badge">{room.badge}</span>}{room.twin&&<span className="rooms-badge rooms-badge--warn" data-testid="rooms-item-twin" title={room.twin}>이름 겹침</span>}{room.quiet&&<span>{room.quiet}</span>}</span>}
    </span>
    {room.isNew&&<span className="rooms-chip rooms-chip--new" data-testid="rooms-item-new">새 기기</span>}
    {room.open>0&&<span className="rooms-chip" data-testid="rooms-item-open" aria-label={`결과 확인 전 ${room.open}건`} title="결과 확인 전">{room.open}</span>}
    {room.unread>0&&<span className="rooms-chip rooms-chip--unread" data-testid="rooms-item-unread" aria-label={`읽지 않음 ${room.unread}개`}>{room.unread}</span>}
  </button>{children}</li>;
}

const NEEDS_ICON={request:Monitor,fanout:Users,conversation:Bot,routine:CalendarClock} as const;
/**
 * 「확인 필요」 (src/agentstozNeedsMe.ts): what waits for the person, newest first. Each item opens the place where the
 * person acts; nothing here sends, checks or answers.
 */
function NeedsMePane({items,botsRead,botsError,onOpen}:{items:readonly NeedsMeItem[];botsRead:boolean;botsError:string;onOpen:(item:NeedsMeItem)=>void}){
  return <section className="rooms-pane" data-testid="rooms-needs" aria-label="확인 필요">
    <header className="rooms-pane__head"><div className="rooms-pane__title"><h2>확인 필요</h2>
      <p className="rooms-pane__sub" data-testid="rooms-needs-sub">결과를 모르는 요청, 확인 화면에서 기다리는 작업, 멈춘 봇 루틴을 모았습니다. 여기서는 아무것도 보내지 않습니다. 누르면 확인할 곳이 열립니다.</p></div></header>
    <div className="rooms-pane__body">
      {botsError&&<p className="rooms-hint rooms-hint--error" role="alert" data-testid="rooms-needs-bots-error">아젠투지봇 기록을 읽지 못했습니다. {botsError}</p>}
      {items.length===0?<p className="rooms-hint" data-testid="rooms-needs-empty">지금 확인할 것이 없습니다.{botsRead?'':' 봇 기록은 아직 읽는 중입니다.'}</p>
        :<ul className="rooms-needs" aria-label="확인할 것">{items.map(item=>{const Icon=NEEDS_ICON[item.kind];
          return <li key={item.key} className="rooms-needs__item" data-testid="rooms-needs-item" data-kind={item.kind} data-key={item.key}>
            <Icon size={16} aria-hidden className="rooms-needs__icon"/>
            <div className="rooms-needs__body">
              <p className="rooms-needs__title" data-testid="rooms-needs-title">{item.title}</p>
              {item.quote&&<p className="rooms-needs__quote">「{item.quote}」</p>}
              <p className="rooms-needs__detail" data-testid="rooms-needs-detail">{item.detail}</p>
              <time className="rooms-needs__time">{roomTime(item.at)}</time>
            </div>
            <button type="button" className="rooms-button" data-testid="rooms-needs-open" onClick={()=>onOpen(item)}>{item.openLabel}</button>
          </li>;})}</ul>}
    </div>
  </section>;
}
/**
 * Bring one row into view and mark it once per 「확인 필요」 press (`focus.revision`), as soon as the room's rows hold it.
 * Scrolling only: the row's own buttons stay the only way to act on it.
 */
function useRowFocus(focus:{id:string;revision:number}|null|undefined,ids:readonly string[]|null,attribute:'data-request'|'data-fanout'){
  const section=useRef<HTMLElement>(null),applied=useRef<number|null>(null);
  const [marked,setMarked]=useState<string|null>(null);
  const present=!!focus&&!!ids?.includes(focus.id);
  useEffect(()=>{
    if(!focus||!present||applied.current===focus.revision)return;
    applied.current=focus.revision;setMarked(focus.id);
    // After the timeline's own follow-the-newest scroll for this render.
    const frame=requestAnimationFrame(()=>section.current?.querySelector(`[${attribute}="${CSS.escape(focus.id)}"]`)?.scrollIntoView({block:'center'}));
    return()=>cancelAnimationFrame(frame);
  },[focus,present,attribute]);
  return {section,marked};
}

function MissingRoom({loading,error,retrying,onRetry,onAll}:{
  loading:boolean;error:string;retrying:boolean;onRetry:()=>void;onAll:()=>void;
}){
  return <section className="rooms-pane rooms-pane--center" data-testid="rooms-missing" aria-label="기기 방 상태">
    {loading?<p className="rooms-hint" role="status">기기 목록을 받고 있습니다…</p>
      :error?retrying?<p className="rooms-hint" role="status">기기 목록을 다시 확인하고 있습니다…</p>
        :<p className="rooms-hint rooms-hint--error" role="alert">기기 목록을 확인하지 못했습니다. {error}</p>
      :<p>이 방의 기기는 지금 커뮤니티 목록에 없고, 이 기기가 보낸 기록도 없습니다.</p>}
    <div className="rooms-room-status-actions">
      {error&&<button type="button" className="rooms-button rooms-button--primary" disabled={retrying} onClick={onRetry}>기기 목록 다시 확인</button>}
      <button type="button" className="rooms-button" onClick={onAll}>전체방으로</button>
    </div>
  </section>;
}

function AddDevicePane({devices}:{devices:CommunityControlDevices|null}){
  return <section className="rooms-pane" data-testid="rooms-add-pane">
    <header className="rooms-pane__head"><h2>기기 추가</h2></header>
    <div className="rooms-pane__body rooms-prose">
      <p>새 기기에서 AgentsToZ를 열고 「커뮤니티 입장·승인」(아젠투지 설정 옆)에서 이 기기와 같은 커뮤니티에 입장하면, 이 목록에 그 기기의 방이 저절로 생깁니다. 처음 보이는 기기에는 「새 기기」가 붙습니다.</p>
      <p>Windows PC도 입장하면 방이 생기고, OPS 수신이 승인되기 전에는 「Windows · 작업은 아직 못 받음」으로 보입니다. 그 방에 이 기기가 확인한 이유와 승인 순서(서명된 컴퓨터 전체 설치 → 그 PC의 Viewer에서 「OPS 등록 요청」 → 관리 기기 승인 → 「OPS 수신 활성화」)가 나옵니다. 커뮤니티 입장은 그대로 유지됩니다.</p>
      <p className="rooms-hint" data-testid="rooms-add-legend">{WINDOWS_OPS_DOT_BADGE_LINE}</p>
      {devices&&!devices.inside&&<p className="rooms-hint">이 기기가 커뮤니티에 입장해야 다른 기기가 보입니다.</p>}
      <CommunityDeviceRegistration/>
    </div>
  </section>;
}

/**
 * This Mac's own room: the tasks other devices gave it, read from the receiving ledger (2026-11-08, 「1호만 이렇게」).
 * A read only — the room starts, claims and answers nothing; the work happens in this Mac's OPS window.
 */
function SelfRoom({room,visible}:{room:AgentstozRoom;visible:boolean}){
  const [rows,setRows]=useState<OpsReceivedRequest[]|null>(null),[readError,setReadError]=useState(''),[error,setError]=useState('');
  const [more,setMore]=useState(false),shownRev=useRef<string|null>(null);
  const [showReceivingSettings,setShowReceivingSettings]=useState(false);
  usePoll(async()=>{
    try{const read=await readReceived(shownRev.current);setReadError('');
      if(read){const {rows:next,more:older,rev}=read;shownRev.current=rev;setRows(prior=>prior&&JSON.stringify(prior)===JSON.stringify(next)?prior:next);setMore(older);}
      return true;}
    catch(e){setReadError(`받은 작업을 읽지 못했습니다. ${errorText(e)}`);return false;}
  },ROOM_POLL_MS,visible);
  const openOps=()=>{setError('');void requestAgentstozRoomsAction({kind:'ops-workroom'}).catch(e=>setError(errorText(e)));};
  return <section className="rooms-pane" data-testid="rooms-self">
    <header className="rooms-pane__head">
      <div className="rooms-pane__title"><h2>{room.name}</h2><p className="rooms-pane__sub" data-testid="rooms-self-meta">다른 기기가 이 기기에 맡긴 작업</p></div>
      <button type="button" className="rooms-button" data-testid="rooms-self-ops" onClick={openOps}>{room.name} 워크룸 열기</button>
    </header>
    {room.platform==='win32'&&isTauri()&&<details className="rooms-self-receiving" onToggle={event=>setShowReceivingSettings(event.currentTarget.open)}>
      <summary>이 PC의 OPS 수신 설정</summary>
      <div className="rooms-self-receiving__body"><CommunityDeviceRegistration visible={visible&&showReceivingSettings}/></div>
    </details>}
    {room.twin&&<p className="rooms-note" role="note" data-testid="rooms-self-twin" data-status="twin">{room.twin}</p>}
    <RoomTimeline testId="rooms-self-timeline">
      {rows===null&&!readError&&<li className="rooms-hint">받은 작업을 읽고 있습니다…</li>}
      {more&&<li className="rooms-hint" data-testid="rooms-self-more">이 방에는 최근 받은 작업만 보입니다. 오래된 작업은 이 기기의 OPS 워크룸에서 확인하세요.</li>}
      {rows?.length===0&&<li className="rooms-hint" data-testid="rooms-self-empty">다른 기기가 이 기기에 맡긴 작업이 아직 없습니다. 맡긴 작업은 이 기기의 아젠투지(OPS) 창에서 처리되고, 결과는 맡긴 기기로 돌아갑니다.</li>}
      {rows?.map(row=><ReceivedRow key={row.requestId} row={row}/>)}
    </RoomTimeline>
    {readError&&<p className="rooms-hint rooms-hint--error rooms-view__error" role="alert" data-testid="rooms-self-read-error">{readError}</p>}
    {error&&<p className="rooms-hint rooms-hint--error rooms-view__error" role="alert" data-testid="rooms-self-error">{error}</p>}
    <p className="rooms-composer rooms-composer--closed" data-testid="rooms-self-closed">
      이 기기의 아젠투지에게 직접 말하려면 위의 「{room.name} 워크룸 열기」를 누르세요. 이 기기의 워크룸 질문은 호출 도크의 「삐삐함」에서 확인하세요.
    </p>
  </section>;
}

function ReceivedRow({row}:{row:OpsReceivedRequest}){
  const view=receivedView(row),r=row.receipt;
  const from=row.from?communityDeviceLabel(row.from):row.via==='mobile'?'휴대폰':'다른 기기';
  // The same shape as a device room's turn (P1): their bubble, one status line, this Mac's answer, and 「자세히」.
  return <li className="rooms-row" data-testid="rooms-received" data-request={row.requestId} data-tone={view.tone}>
    <div className="rooms-bubble"><p className="rooms-bubble__from" data-testid="rooms-received-from">{from}{row.via==='mobile'&&row.from&&<span className="rooms-badge">휴대폰</span>}</p>
      <p className="rooms-text">{roomMineText(row.text)}</p>{row.text!==roomMineText(row.text)&&<p className="rooms-hint" data-testid="rooms-received-quoted">앞 대화를 함께 보냈습니다</p>}<time>{roomTime(r.createdAt)}</time></div>
    <p className="rooms-status rooms-status--mine"><Tone tone={view.tone}>{view.label}</Tone></p>
    {r.message&&!r.result&&<p className="rooms-status__progress rooms-status--mine">{r.message}</p>}
    {r.result&&<div className="rooms-bubble rooms-bubble--mine"><p className="rooms-text rooms-reply__result" data-testid="rooms-received-result">{r.result}</p><time>{roomTime(r.updatedAt)}</time></div>}
    <div className="rooms-reply rooms-reply--mine">
      {view.note&&<p className="rooms-reply__note" data-testid="rooms-received-note">{view.note}</p>}
      <details className="rooms-details"><summary>자세히</summary>
        {r.sessionId&&<p className="rooms-reply__meta">이 기기의 아젠투지(OPS) 창: {r.windowOpened?'새 창 열림 확인':r.windowFallback?'본창 워크룸에서 열림':'열기 대기'}</p>}
        {r.evidence&&<p className="rooms-text rooms-reply__evidence">근거: {r.evidence}</p>}
        <p className="rooms-reply__id">요청 ID {row.requestId}</p>
      </details>
    </div>
  </li>;
}

function DeviceRoom({room,drafts,visible,focus,onLedgerChange}:{room:AgentstozRoom;drafts:Map<string,DeviceRoomDraft>;visible:boolean;
  focus?:{id:string;revision:number}|null;onLedgerChange:()=>Promise<void>}){
  const [rows,setRows]=useState<OpsSentRequest[]|null>(null),[error,setError]=useState(''),[readError,setReadError]=useState(''),[busy,setBusy]=useState(false);
  const [acting,setActing]=useState<string|null>(null);
  const [limit,setLimit]=useState(ROOM_DEVICE_PAGE),[older,setOlder]=useState<RoomOlder>(null);
  const [draftRecord]=useState(()=>drafts.get(room.key)??new DeviceRoomDraft());
  useEffect(()=>{
    drafts.set(room.key,draftRecord);
    return ()=>{
      const {text,sending}=draftRecord.snapshot();
      if(!text&&!sending&&!draftRecord.pending)drafts.delete(room.key);
    };
  },[drafts,room.key,draftRecord]);
  const inFlight=useRef(new Set<string>());
  // Reads this window started and when it last read each request ID (the per-row pacing of roomPollTargets).
  const reading=useRef(new Set<string>()),lastRead=useRef(new Map<string,number>()),alive=useAlive();
  const rowsRef=useRef<OpsSentRequest[]|null>(null),pageRev=useRef<{key:string;rev:string|null}>({key:'',rev:null}),order=useReadOrder();
  const reachable=!!room.endpointId&&room.status!=='left';
  const canBrowseWorkroom=reachable&&room.canAsk&&!communityDeviceNotMac(room.platform);
  const deviceId=room.deviceId!;
  const load=useCallback(async():Promise<OpsSentRequest[]|null>=>{
    const key=`${deviceId}|${limit}`,known=pageRev.current.key===key?pageRev.current.rev:null,n=order.start();
    try{const page=await readLedger({deviceId,kind:'request',limit},known);
      setReadError('');
      if(!page||!order.latest(n))return rowsRef.current;
      pageRev.current={key,rev:page.rev};const next=[...page.requests].reverse();rowsRef.current=next;
      // Older rows: a wider page while the ledger's own limit allows; past that, or when the sizes cut the page, say which.
      const cut=deviceRoomOlder({more:page.more,rows:next.length,limit});
      setRows(prior=>JSON.stringify(prior)===JSON.stringify(next)?prior:next);setOlder(prior=>JSON.stringify(prior)===JSON.stringify(cut)?prior:cut);return next;}
    catch(e){setReadError(`보낸 기록을 읽지 못했습니다. ${errorText(e)}`);return null;}
  },[deviceId,limit,order]);
  const showOlder=()=>{setLimit(prior=>Math.min(ROOM_DEVICE_PAGE_MAX,prior+ROOM_DEVICE_PAGE));};
  useEffect(()=>{if(limit>ROOM_DEVICE_PAGE)void load();},[limit,load]);
  const refresh=useCallback(async()=>{const next=await load();void onLedgerChange();return next;},[load,onLedgerChange]);
  // When this room's own read settles a row, the sidebar reads the ledger now instead of on its next 5 s round, so
  // the row's 「끝냈어요」 and the room's 「일하는 중」 dot never stand side by side (persona audit 03, 2026-12-17).
  const settledKey=useMemo(()=>rows?rows.filter(row=>opsSentSettled(row)).map(row=>row.requestId).join(','):null,[rows]);
  const seenSettled=useRef<string|null>(null);
  useEffect(()=>{
    if(settledKey===null)return;
    const prior=seenSettled.current;seenSettled.current=settledKey;
    if(prior!==null&&prior!==settledKey)void onLedgerChange();
  },[settledKey,onLedgerChange]);
  useEffect(()=>{
    const pending=draftRecord.pending;
    if(!pending||!rows?.some(row=>row.requestId===pending.id&&row.deviceId===deviceId&&row.receipt))return;
    draftRecord.pending=null;draftRecord.frozen=null;
    draftRecord.finishDelivery(pending.id,true);
  },[deviceId,draftRecord,rows]);
  // Reads only, each recorded on this Mac's ledger, failures included; each row at its own pace (deviceRoomPollRound).
  usePoll(()=>deviceRoomPollRound({load,reachable,busy:inFlight.current,reading:reading.current,lastRead:lastRead.current,now:()=>Date.now(),alive:()=>alive.current,
    status:requestId=>opsAction({operation:'status',endpointId:room.endpointId,requestId})}),ROOM_POLL_MS,visible,`${deviceId}|${room.endpointId??''}`);
  // The newest rows a worker took up read their 업무 스레드 by themselves; older ones on a button (src/opsRoomThreadModel.ts).
  const autoThreads=useMemo(()=>opsRoomThreadAutoRows(rows??[],Date.now()),[rows]);
  const rowIds=useMemo(()=>rows?.map(row=>row.requestId)??null,[rows]);
  const {section,marked}=useRowFocus(focus,rowIds,'data-request');

  const openWorkroom=useCallback(()=>{setError('');if(room.endpointId)void requestAgentstozRoomsAction({kind:'device-workroom',key:room.endpointId}).catch(e=>setError(errorText(e)));},[room.endpointId]);
  const act=async(row:OpsSentRequest,kind:'check'|'resend')=>{
    if(!room.endpointId)return;
    inFlight.current.add(row.requestId);setActing(row.requestId+kind);setError('');
    try{
      if(kind==='check')await opsAction({operation:'status',endpointId:room.endpointId,requestId:row.requestId});
      else await submitRoomTask(room.endpointId,deviceId,row.requestId,row.text);
    }catch(e){setError(`${kind==='check'?'확인':'다시 보내기'}: ${errorText(e)}`);}
    finally{inFlight.current.delete(row.requestId);setActing(null);await refresh();}
  };
  // 「앞 대화 이어서」 (P4, sender-only): the last finished turns ride along as a quoted block. The full text is fixed at the
  // first press: pressing again after an unknown outcome sends the same ID with the same bytes, even if an answer came since.
  const [carry,setCarry]=useState(draftRecord.carry);
  const carryTurns=useMemo(()=>roomContinueTurns(rows??[]).length,[rows]);
  const send=useCallback(async(draft:string):Promise<boolean>=>{
    if(!room.endpointId||!room.canAsk)return false;
    let mine:string;try{mine=opsRequestText(draft);}catch(e){setError(errorText(e));return false;}
    const requestId=sendIdFor(draftRecord.pending,mine,()=>crypto.randomUUID());
    let text:string;
    if(draftRecord.frozen?.id===requestId)text=draftRecord.frozen.text;
    else{
      try{text=opsRequestText(carry?roomContinuation(rowsRef.current??[],mine).text:mine,OPS_REQUEST_MAX_TEXT_BYTES,false);}catch(e){setError(errorText(e));return false;}
      draftRecord.frozen={id:requestId,text};
    }
    draftRecord.pending={id:requestId,text:mine};draftRecord.trackDelivery(requestId);inFlight.current.add(requestId);setBusy(true);setError('');
    let failure:unknown=null;
    try{await submitRoomTask(room.endpointId,deviceId,requestId,text);}catch(e){failure=e;}
    finally{inFlight.current.delete(requestId);setBusy(false);}
    const next=await refresh();
    // The ledger is written before anything is sent. A row means the request is held there, with its own check and
    // resend; no row after a definite refusal means nothing left this Mac.
    if(draftRecord.pending===null||next?.some(row=>row.requestId===requestId&&row.deviceId===deviceId)){
      draftRecord.pending=null;draftRecord.frozen=null;draftRecord.finishDelivery(requestId,true);return true;
    }
    if(failure&&errorOutcome(failure)==='not-sent'){draftRecord.pending=null;draftRecord.frozen=null;draftRecord.finishDelivery(requestId,false);setError(`${errorText(failure)} 보내지 않았습니다.`);return false;}
    draftRecord.markDeliveryUnconfirmed(requestId,`${failure?errorText(failure)+' ':''}보냈는지 확인하지 못했습니다. 그대로 다시 누르면 같은 요청 ID로 보내므로 두 번 실행되지 않습니다.`);
    return false;
  },[room.endpointId,room.canAsk,refresh,carry,draftRecord,deviceId]);

  return <section ref={section} className="rooms-pane" data-testid="rooms-device" data-device={deviceId}>
    <header className="rooms-pane__head">
      <div className="rooms-pane__title"><h2>{room.name}</h2>
        <p className="rooms-pane__sub" data-testid="rooms-device-meta">{room.status==='preparing'&&room.badge?room.badge:`${platformName(room.platform)}${room.badge?` · ${room.badge}`:''}`}{room.quiet?` · ${room.quiet}`:room.signal?` · ${room.signal}`:''}</p></div>
      {/* The generic session directory can only open eligible community Workroom devices. */}
      {canBrowseWorkroom&&<button type="button" className="rooms-button" data-testid="rooms-device-workroom" onClick={openWorkroom}>작업 세션 보기</button>}
      <OpenMacScreenButton deviceId={deviceId} platform={room.platform} name={room.name} buttonClass="rooms-button" hintClass="rooms-hint"/>
    </header>
    {room.twin&&<p className="rooms-note" role="note" data-testid="rooms-device-twin" data-status="twin">{room.twin}</p>}
    {room.note&&<p className="rooms-note" data-testid="rooms-device-note" data-status={room.status}>{room.note}</p>}
    {room.steps&&<RoomStepsView steps={room.steps}/>}
    <RoomTimeline testId="rooms-device-timeline">
      {rows===null&&!readError&&<li className="rooms-hint">보낸 기록을 읽고 있습니다…</li>}
      {older&&(older.kind==='button'
        ?<li><button type="button" className="rooms-button" data-testid="rooms-device-older" onClick={showOlder}>이전 기록 더 보기</button></li>
        :<li className="rooms-hint" data-testid="rooms-device-older-cut" data-reason={older.reason}>{older.text}</li>)}
      {rows?.length===0&&<li className="rooms-hint" data-testid="rooms-device-empty">이 기기에 맡긴 작업이 아직 없습니다.{room.canAsk?' 아래에 적어 보내면 그 기기의 아젠투지(OPS)가 처리하고 결과를 이 방으로 돌려줍니다.':''}</li>}
      {rows?.map(row=><RequestRow key={row.requestId} row={row} reachable={reachable} canAsk={room.canAsk} acting={acting} onAct={act}
        endpointId={room.endpointId??null} deviceName={room.name} deviceId={deviceId} platform={room.platform} visible={visible} autoThreads={autoThreads.has(row.requestId)} focused={marked===row.requestId}
        onWorkroom={canBrowseWorkroom?openWorkroom:null}/>)}
    </RoomTimeline>
    {readError&&<p className="rooms-hint rooms-hint--error rooms-view__error" role="alert" data-testid="rooms-device-read-error">{readError}</p>}
    <RoomSendError record={draftRecord} error={error} testId="rooms-device-error"/>
    {room.canAsk&&reachable
      ?<RoomComposer record={draftRecord} testid="rooms-device-composer" label={`${room.name}에 맡길 작업`} placeholder={`${communityDeviceShortName(room.name)}에게 맡길 일을 적으세요`}
        maxBytes={OPS_REQUEST_MAX_TEXT_BYTES} busy={busy} disabled={false} sendLabel="작업 맡기기" onSend={send}>
        {carryTurns>0&&<label className="rooms-carry" data-testid="rooms-device-carry" title="받는 기기가 「그거」·「아까 것」을 알아듣도록 이 방의 최근 답을 인용해 함께 보냅니다. 지시로 쓰이지 않습니다.">
          <input type="checkbox" checked={carry} disabled={busy} onChange={e=>{draftRecord.carry=e.target.checked;setCarry(draftRecord.carry);}}/>앞 대화 이어서 · 최근 {carryTurns}건</label>}
      </RoomComposer>
      :<p className="rooms-composer rooms-composer--closed" data-testid="rooms-device-closed">{room.status==='preparing'?'이 기기는 OPS 작업 받기를 준비하고 있습니다. 준비되면 여기서 바로 보낼 수 있습니다.':'이 기기는 지금 커뮤니티 목록에 없어 보낼 수 없습니다.'}</p>}
  </section>;
}

/** The ordered steps that open a Windows PC for OPS work, with what the dot and the badge mean (2026-12-06). Text only. */
function RoomStepsView({steps}:{steps:RoomSteps}){
  return <section className="rooms-steps" data-testid="rooms-device-steps" aria-label={steps.title}>
    <p className="rooms-steps__title">{steps.title}</p>
    <ol>{steps.items.map(item=><li key={item}>{item}</li>)}</ol>
    <p className="rooms-steps__legend" data-testid="rooms-device-legend">{steps.legend}</p>
  </section>;
}

/**
 * One sent request as a turn of the 1:1 conversation with the device's bot (P1): my bubble, one status line, the bot's
 * answer, a confirm card while it waits for the person, and the request ID and evidence under 「자세히」. The buttons are
 * the same-ID ones `requestView` allows; nothing here sends new work.
 */
function RequestRow({row,reachable,canAsk,acting,onAct,endpointId,deviceName,deviceId,platform,visible,autoThreads,focused,onWorkroom}:{row:OpsSentRequest;reachable:boolean;canAsk:boolean;acting:string|null;focused?:boolean;
  onAct:(row:OpsSentRequest,kind:'check'|'resend')=>void;endpointId:string|null;deviceName:string;deviceId:string;platform:AgentstozRoom['platform'];visible:boolean;autoThreads:boolean;
  onWorkroom:(()=>void)|null}){
  const short=communityDeviceShortName(deviceName);
  const turn=deviceChatTurn(row,Date.now(),{present:reachable,deviceName:short}),r=row.receipt,busy=acting!==null;
  const [open,setOpen]=useState(false);
  const checkButton=reachable&&turn.canCheck&&<button type="button" className="rooms-button" disabled={busy} data-testid="rooms-request-check" onClick={()=>onAct(row,'check')}>
    {acting===row.requestId+'check'?'확인 중…':'같은 요청 확인'}</button>;
  return <li className={`rooms-row${focused?' rooms-row--focus':''}`} data-testid="rooms-request" data-request={row.requestId} data-tone={turn.status.tone} data-focused={focused?'true':undefined}>
    <div className={`rooms-bubble rooms-bubble--mine${turn.mine.by==='ai'?' rooms-bubble--ai':''}`} data-sent-by={turn.mine.by}>
      {turn.mine.by==='ai'&&<p className="rooms-sender" data-testid="rooms-request-sender">AI가 보낸 요청 · 이 Mac의 에이전트나 봇이 OPS 도구로 보냈습니다</p>}
      <p className="rooms-text" data-testid="rooms-request-text">{turn.mine.folded&&!open?chatMinePreview(turn.mine.text):turn.mine.text}</p>
      {turn.mine.folded&&<button type="button" className="rooms-link" data-testid="rooms-request-more" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'접기':'더 보기'}</button>}
      <time>{roomTime(row.createdAt)}</time></div>
    <p className="rooms-status" data-testid="rooms-request-status"><Tone tone={turn.status.tone}>{turn.status.text}</Tone></p>
    <RequestLadderView track={turn.ladder} receiver={short} format={roomTime} className="rooms-ladder"/>
    {turn.progress&&!turn.reply&&<p className="rooms-status__progress" data-testid="rooms-request-progress">{turn.progress}</p>}
    {turn.attention&&<div className="rooms-confirm" role="status" data-testid="rooms-request-attention">
      <p>{turn.attention}</p>
      {reachable&&<div className="rooms-reply__actions">
        <OpenMacScreenButton deviceId={deviceId} platform={platform} name={deviceName} buttonClass="rooms-button" hintClass="rooms-hint"/>
        {onWorkroom&&<button type="button" className="rooms-button" data-testid="rooms-request-workroom" onClick={onWorkroom}>작업 세션 보기</button>}
        {checkButton}
      </div>}
    </div>}
    {turn.reply&&<div className="rooms-bubble rooms-bubble--bot" data-testid="rooms-request-reply">
      <p className="rooms-bubble__from">{short}</p>
      <p className="rooms-text rooms-reply__result" data-testid="rooms-request-result">{turn.reply}</p>
      {r&&<time>{roomTime(r.updatedAt)}</time>}</div>}
    <div className="rooms-reply">
      {turn.note&&<p className="rooms-reply__note" data-testid="rooms-request-note">{turn.note}</p>}
      {reachable&&endpointId&&r&&['running','needs-attention','completed'].includes(r.state)&&
        <OpsRequestThreads endpointId={endpointId} deviceName={deviceName} requestId={row.requestId} auto={autoThreads} growing={opsRoomThreadLinksMayGrow(row)} visible={visible}/>}
      {reachable&&(!turn.attention&&turn.canCheck||turn.canResend&&canAsk)&&<div className="rooms-reply__actions">
        {!turn.attention&&checkButton}
        {turn.canResend&&canAsk&&<button type="button" className="rooms-button" disabled={busy} data-testid="rooms-request-resend" onClick={()=>onAct(row,'resend')}>
          {acting===row.requestId+'resend'?'보내는 중…':'같은 요청 다시 보내기'}</button>}
      </div>}
      <details className="rooms-details" data-testid="rooms-request-details">
        <summary>자세히</summary>
        <p className="rooms-reply__label">{turn.details.label}</p>
        {turn.details.window&&<p className="rooms-reply__meta">상대 아젠투지(OPS) 창: {turn.details.window}</p>}
        {turn.details.evidence&&<p className="rooms-text rooms-reply__evidence">근거: {turn.details.evidence}</p>}
        <p className="rooms-reply__id">요청 ID {turn.details.requestId}</p>
      </details>
    </div>
  </li>;
}

function HallRoom({room,draft,announcementDraft,rooms,overview,inside,visible,now,focus,onLedgerChange,onSelfName,onOpenRoom}:{room:AgentstozRoom;draft:HallRoomDraft;announcementDraft:RoomDraft;rooms:readonly AgentstozRoom[];
  focus?:{id:string;revision:number}|null;
  overview:readonly OpsSentFanout[];inside:boolean|null;visible:boolean;now:number;onLedgerChange:()=>Promise<void>;onSelfName:(name:string)=>void;
  onOpenRoom:(key:string)=>void}){
  const [chat,setChat]=useState<RemoteCommunityState|null>(null),[error,setError]=useState(''),[readError,setReadError]=useState(''),[busy,setBusy]=useState(false);
  // Full fan-out rows (each device's answer, the question to ask again), read apart from the room list's summaries.
  const [fanouts,setFanouts]=useState<OpsSentFanout[]>([]),[fanoutError,setFanoutError]=useState(''),[cut,setCut]=useState<string|null>(null);
  const fanoutsRef=useRef<OpsSentFanout[]>([]),fanoutsRev=useRef<string|null>(null),order=useReadOrder();
  // The room list's summaries: the badge counts what 전체방 reads, and its own page may leave some of those out for size.
  const overviewRef=useRef(overview);overviewRef.current=overview;
  const reading=useRef(new Set<string>()),lastRead=useRef(new Map<string,number>()),alive=useAlive();
  const loadFanouts=useCallback(async():Promise<OpsSentFanout[]|null>=>{
    const n=order.start();
    try{const page=await readLedger({kind:'fanout',limit:HALL_FANOUT_LIMIT},fanoutsRev.current);setFanoutError('');
      if(!page||!order.latest(n))return fanoutsRef.current;
      fanoutsRev.current=page.rev;fanoutsRef.current=page.fanouts;setCut(hallOlder({more:page.more,rows:page.fanouts.length}));
      setFanouts(prior=>JSON.stringify(prior)===JSON.stringify(page.fanouts)?prior:page.fanouts);return page.fanouts;}
    catch(e){setFanoutError(`모든 OPS에 물은 기록을 읽지 못했습니다. ${errorText(e)}`);return null;}
  },[]);
  const refreshFanouts=useCallback(async()=>{await loadFanouts();await onLedgerChange();},[loadFanouts,onLedgerChange]);
  useEffect(()=>{
    const pending=draft.pendingAsk;
    if(!pending||!fanouts.some(fanout=>fanout.fanoutId===pending.id&&fanout.devices.some(device=>device.receipt)))return;
    draft.pendingAsk=null;
    draft.finishDelivery(pending.id,true);
  },[draft,fanouts]);
  const [acting,setActing]=useState<string|null>(null);
  const [expanded,setExpanded]=useState<ReadonlySet<number>>(()=>new Set());
  const cursor=useRef(0),composing=useRef(false),inFlight=useRef(new Set<string>());
  const advance=(seq:number)=>{if(Number.isSafeInteger(seq)&&seq>cursor.current)cursor.current=seq;};
  const take=useCallback((value:unknown)=>{
    const next=normalizeRemoteCommunityState((value as {community?:unknown}).community,CHAT_LIMITS);
    setChat(prior=>({...next,messages:prior?mergeRemoteCommunityMessages(prior.messages,next.messages,LOCAL_COMMUNITY_MESSAGE_LIMIT):next.messages}));
    advance(next.nextSeq);
    const self=next.members.find(m=>m.self&&m.kind==='ops')??next.members.find(m=>m.self);if(self)onSelfName(self.name);
  },[onSelfName]);
  usePoll(async()=>{
    // Korean composition must not have the log replaced under it.
    if(composing.current)return;
    // The first read opens on the room's last 40 lines (one Mac payload), not the phone's 5.
    try{take(await manageAgentDialogue('community-read',cursor.current?{afterSeq:cursor.current}:{firstReadTail:HALL_FIRST_READ_LINES}));setReadError('');return true;}
    catch(e){setReadError(`아젠투지 대화를 받지 못했습니다. ${errorText(e)}`);return false;}
  },ROOM_CHAT_MS,visible);
  // Side by side and paced like a device room's rows; each answer shows as soon as its read returns. The same fan-outs
  // the 「결과 확인 전」 badge counts (hallPollRound → hallFanoutScope): this page's rows, and the room list's for any it left out.
  usePoll(()=>hallPollRound({load:loadFanouts,overview:()=>overviewRef.current,busy:inFlight.current,reading:reading.current,lastRead:lastRead.current,
    now:()=>Date.now(),alive:()=>alive.current,askWait:t=>opsAction({operation:'ask-wait',fanoutId:t.fanoutId,endpointIds:t.endpointIds,timeoutMs:0})}),ROOM_POLL_MS,visible);

  // Only the devices the sidecar will actually ask (src/agentstozRooms.ts `canFanout`); the others say why they are left out.
  const askable=rooms.filter(r=>r.kind==='device'&&r.status!=='left'&&r.canFanout),preparing=rooms.filter(r=>r.status==='preparing');
  const leftOut=rooms.filter(r=>r.kind==='device'&&r.status!=='left'&&r.fanoutSkip);
  // A device is asked again only at the endpoint it was asked at: its request ID is derived from that endpoint.
  const listed=useMemo(()=>new Set(rooms.flatMap(r=>r.endpointId&&r.status!=='left'?[r.endpointId]:[])),[rooms]);
  const onComposing=useCallback((active:boolean)=>{composing.current=active;},[]);
  // P2: who a post is for comes from its leading @mentions (src/agentstozRoomRouter.ts); no mention asks every OPS that can answer.
  const [mode,setMode]=useState<RoomPostMode>(draft.mode);
  // Seats (PLAN 4-3) from the same read as the 선임: a seated device is called by its seat.
  const [seats,setSeats]=useState<CommunitySeat[]|null>(null);
  const routerDevices=useMemo(()=>withSeats(rooms.filter(r=>r.kind==='device'&&r.status!=='left').map((r):RouterDevice=>({key:r.key,name:r.name,
    short:communityDeviceShortName(r.name),endpointId:r.endpointId??null,canAsk:r.canAsk,canFanout:r.canFanout,badge:r.badge})),seats),[rooms,seats]);
  // Who leads 전체방 (the 선임 lease, src/communitySeniorLease.ts): a post that names nobody goes there. Read while visible.
  const [senior,setSenior]=useState<RoomSenior|undefined>(undefined);
  const seniorHeld=senior?.state==='held'?senior.label:null;
  usePoll(async()=>{const r=await communityControlRequest({operation:'seats'}) as {senior?:RoomSenior;seats?:unknown};if(r?.senior)setSenior(r.senior);
    const read=normalizeCommunitySeatReply(r?.seats)?.seats??null;setSeats(prior=>JSON.stringify(prior)===JSON.stringify(read)?prior:read);},20_000,visible);
  const help=useCallback((text:string):ComposerHelp=>{
    const previous=draft.retryRoute(text,mode);
    if(previous)return {preview:`처음 선택한 기기에 같은 요청으로 확인합니다. ${routePreview(previous)}`,error:false,suggestions:[],apply:applyMention};
    const suggestions=mentionSuggestions(text,routerDevices);
    if(!text.trim()||suggestions.length&&/@[^\s,@]*$/.test(text))return {preview:null,error:false,suggestions,apply:applyMention};
    const route=routeRoomPost({text,devices:routerDevices,mode,senior});
    return {preview:routePreview(route),error:!route.ok,suggestions,apply:applyMention};
  },[routerDevices,mode,senior,draft]);
  const ask=useCallback(async(text:string,endpointIds:string[]|null):Promise<boolean>=>{
    let question:string;try{question=opsRequestText(text,ROOM_FANOUT_MAX_BYTES);}catch(e){setError(errorText(e));return false;}
    // The same draft to the same devices keeps its fanoutId; naming other devices is another question.
    const key=(endpointIds?endpointIds.join(','):'*')+'\n'+question;
    const fanoutId=sendIdFor(draft.pendingAsk,key,()=>crypto.randomUUID());
    draft.pendingAsk={id:fanoutId,text:key};draft.trackDelivery(fanoutId);inFlight.current.add(fanoutId);setBusy(true);setError('');
    let failure:unknown=null;
    try{await opsAction({operation:'ask',fanoutId,question,...(endpointIds?{endpointIds}:{})});}catch(e){failure=e;}
    finally{inFlight.current.delete(fanoutId);setBusy(false);}
    let recorded=false;
    try{recorded=(await readLedger({kind:'fanout',limit:HALL_FANOUT_LIMIT,summary:true}))?.fanouts.some(f=>f.fanoutId===fanoutId)===true;}catch{/* unknown: keep the ID */}
    await refreshFanouts();
    if(recorded||draft.pendingAsk===null){draft.pendingAsk=null;draft.finishDelivery(fanoutId,true);return true;}
    if(failure&&errorOutcome(failure)==='not-sent'){draft.pendingAsk=null;draft.finishDelivery(fanoutId,false);setError(`${errorText(failure)} 질문은 보내지 않았습니다.`);return false;}
    draft.markDeliveryUnconfirmed(fanoutId,`${failure?errorText(failure)+' ':''}보냈는지 확인하지 못했습니다. 그대로 다시 누르면 기기마다 같은 요청 ID로 묻습니다.`);
    return false;
  },[refreshFanouts,draft]);
  /** One device's work, written to the same ledger its room reads; on success that room opens to follow it. */
  const task=useCallback(async(target:RouterDevice,text:string):Promise<boolean>=>{
    if(!target.endpointId)return false;
    let body:string;try{body=opsRequestText(text);}catch(e){setError(errorText(e));return false;}
    const submitted=draft.snapshot();
    const deviceId=target.key.slice('device:'.length);
    const key=deviceId+'\n'+body;
    const requestId=sendIdFor(draft.pendingTask,key,()=>crypto.randomUUID());
    draft.pendingTask={id:requestId,text:key};setBusy(true);setError('');
    let failure:unknown=null;
    try{await submitRoomTask(target.endpointId,deviceId,requestId,body);}catch(e){failure=e;}
    finally{setBusy(false);}
    let recorded=false;
    try{recorded=(await readLedger({deviceId,kind:'request',limit:ROOM_DEVICE_PAGE,summary:true}))?.requests.some(r=>r.requestId===requestId)===true;}catch{/* unknown: keep the ID */}
    await onLedgerChange();
    if(recorded){draft.pendingTask=null;if(alive.current&&draft.snapshot()===submitted)onOpenRoom(target.key);return true;}
    if(failure&&errorOutcome(failure)==='not-sent'){draft.pendingTask=null;setError(`${errorText(failure)} 보내지 않았습니다.`);return false;}
    setError(`${failure?errorText(failure)+' ':''}맡겼는지 확인하지 못했습니다. 그대로 다시 누르면 같은 요청 ID로 보내므로 두 번 실행되지 않습니다.`);
    return false;
  },[onLedgerChange,onOpenRoom,alive,draft]);
  /** This Mac leads: the post goes into its own OPS under one ID, and its 「이 Mac」 room shows it with the answer. */
  const selfPost=useCallback(async(postMode:RoomPostMode,text:string):Promise<boolean>=>{
    let body:string;try{body=opsRequestText(text);}catch(e){setError(errorText(e));return false;}
    const submitted=draft.snapshot();
    const key=postMode+'\n'+body,postId=sendIdFor(draft.pendingSelf,key,()=>crypto.randomUUID());
    draft.pendingSelf={id:postId,text:key};setBusy(true);setError('');
    try{await communityControlRequest({operation:'senior-self-post',postId,mode:postMode,text:body});draft.pendingSelf=null;if(alive.current&&draft.snapshot()===submitted)onOpenRoom(ROOM_SELF);return true;}
    catch(e){setError(`${errorText(e)} 그대로 다시 누르면 같은 요청 ID로 보내므로 두 번 실행되지 않습니다.`);return false;}
    finally{setBusy(false);}
  },[onOpenRoom,alive,draft]);
  const post=useCallback(async(text:string):Promise<boolean>=>{
    const route=draft.retryRoute(text,mode)??routeRoomPost({text,devices:routerDevices,mode,senior});
    if(!route.ok){setError(route.message);return false;}
    const before=draft.pendingFor(route);
    const sending=route.senior?.kind==='self'?selfPost(route.mode,route.text)
      :route.senior?task(route.targets[0]!,seniorPostText(route.mode,route.text))
      :route.mode==='task'?task(route.targets[0]!,route.text)
      :ask(route.text,route.all?null:route.targets.map(t=>t.endpointId!));
    const pending=draft.pendingFor(route);
    if(pending&&pending!==before)draft.retry={text:text.trim(),route,requestId:pending.id};
    return sending;
  },[routerDevices,mode,senior,task,ask,selfPost,draft]);
  const actFanout=async(key:string,request:Record<string,unknown>,fanoutId:string)=>{
    inFlight.current.add(fanoutId);setActing(key);setError('');
    try{await opsAction(request);}catch(e){setError(errorText(e));}
    finally{inFlight.current.delete(fanoutId);setActing(null);await refreshFanouts();}
  };

  const items=useMemo(()=>hallTimeline(chat?.messages??[],[...fanouts].reverse()),[chat?.messages,fanouts]);
  const fanoutIds=useMemo(()=>fanouts.map(f=>f.fanoutId),[fanouts]);
  const {section,marked}=useRowFocus(focus,fanoutIds,'data-fanout');
  const outside=inside===false||chat?.inside===false;
  return <section ref={section} className="rooms-pane" data-testid="rooms-hall">
    <header className="rooms-pane__head"><div className="rooms-pane__title"><h2>{room.name}</h2>
      <p className="rooms-pane__sub" data-testid="rooms-hall-reach">{askable.length?`물을 수 있는 OPS: ${askable.map(r=>r.name).join(', ')}`:'지금 물을 수 있는 다른 OPS가 없습니다'}{preparing.length?` · 작업은 아직 못 받음: ${preparing.map(r=>`${r.name}(${platformName(r.platform)})`).join(', ')}`:''}
        {leftOut.length?` · 이번 질문에서 빠짐: ${leftOut.map(r=>`${r.name}(${r.fanoutSkip})`).join(', ')}`:''}</p></div></header>
    {outside&&<p className="rooms-note" data-testid="rooms-hall-outside">이 기기가 커뮤니티에 입장하지 않았습니다. 「커뮤니티 입장·승인」(아젠투지 설정 옆)에서 입장하세요.</p>}
    {!outside&&<RoomPendingQuestions rooms={rooms} visible={visible}/>}
    {!outside&&<HallAnnouncements visible={visible} draft={announcementDraft} />}
    <RoomTimeline testId="rooms-hall-timeline">
      {!chat&&!readError&&!outside&&<li className="rooms-hint">아젠투지 대화를 받고 있습니다…</li>}
      {cut&&<li className="rooms-hint" data-testid="rooms-hall-older-cut">{cut}</li>}
      {chat&&items.length===0&&<li className="rooms-hint">아직 대화가 없습니다. 입장 전에 지나간 대화는 보이지 않습니다.</li>}
      {items.map(item=>item.kind==='message'
        ?<ChatLine key={'m'+item.message.seq} message={item.message} expanded={expanded.has(item.message.seq)}
          onToggle={()=>setExpanded(prior=>{const next=new Set(prior);if(!next.delete(item.message.seq))next.add(item.message.seq);return next;})}/>
        :<FanoutCard key={'f'+item.fanout.fanoutId} fanout={item.fanout} now={now} acting={acting} listed={listed} focused={marked===item.fanout.fanoutId} onAct={actFanout}/>)}
    </RoomTimeline>
    {readError&&<p className="rooms-hint rooms-hint--error rooms-view__error" role="alert" data-testid="rooms-hall-read-error">{readError}</p>}
    {fanoutError&&<p className="rooms-hint rooms-hint--error rooms-view__error" role="alert" data-testid="rooms-hall-fanout-error">{fanoutError}</p>}
    <RoomSendError record={draft} error={error} testId="rooms-hall-error"/>
    {!outside&&<div className="rooms-hall-compose">
      <p className="rooms-hint" data-testid="rooms-hall-ask-hint">
        {/* Where an unaddressed post goes follows the router (src/agentstozRoomRouter.ts): to the 선임 when one is held. */}
        {mode==='ask'?(seniorHeld
            ?`안 부르면 선임(${seniorHeld})이 받습니다. @3호·@모두로 부르면 그 기기마다(최대 ${ROOM_FANOUT_MAX_DEVICES}대) OPS 작업을 하나씩 시작해 기기별 답을 받습니다. 각 기기의 AI 사용량이 듭니다.`
            :`부른 기기(@3호·@모두, 안 부르면 물을 수 있는 Mac 모두 · 최대 ${ROOM_FANOUT_MAX_DEVICES}대)마다 OPS 작업을 하나씩 시작해 기기별 답을 받습니다. 각 기기의 AI 사용량이 듭니다.`)
          :seniorHeld?`안 부르면 선임(${seniorHeld})이 받아 판단합니다. @3호처럼 한 기기를 부르면 그 기기 방으로 옮겨 진행과 답을 보여 줍니다.`
          :'작업은 @로 부른 한 기기에만 맡깁니다. 맡기면 그 기기 방으로 옮겨 진행과 답을 보여 줍니다.'}</p>
      <RoomComposer record={draft} testid="rooms-hall-ask" label="전체방에 보낼 글" help={help}
        placeholder={mode==='ask'?`@3호처럼 부르면 그 기기에만 묻습니다 · ${REMOTE_COMMUNITY_ASK_HINT}`
          :'@3호처럼 한 기기를 부르고 맡길 일을 적으세요'}
        maxBytes={mode==='ask'?ROOM_FANOUT_MAX_BYTES:OPS_REQUEST_MAX_TEXT_BYTES} busy={busy} disabled={!routerDevices.some(d=>d.canAsk&&d.endpointId)}
        sendLabel={mode==='ask'?'묻기':'작업 맡기기'} onSend={post} onComposing={onComposing}>
        <span className="rooms-mode" role="radiogroup" aria-label="보내는 방식" data-testid="rooms-hall-mode">
          {(['ask','task'] as const).map(m=><button key={m} type="button" role="radio" aria-checked={mode===m} data-testid={'rooms-hall-mode-'+m}
            disabled={busy} onClick={()=>{draft.mode=m;setMode(m);}}>{m==='ask'?'질문(읽기만)':'작업'}</button>)}
        </span>
      </RoomComposer>
    </div>}
  </section>;
}

function announcementStore(){try{return window.localStorage;}catch{return null;}}
function HallAnnouncements({visible,draft}:{visible:boolean;draft:RoomDraft}){
  const [open,setOpen]=useState(false),[inside,setInside]=useState(false),[busy,setBusy]=useState(false);
  const [pending,setPending]=useState<PendingAnnouncement[]>([]),[sent,setSent]=useState<SentAnnouncement[]>([]);
  const [error,setError]=useState(''),[readError,setReadError]=useState('');
  // A send whose answer was lost survives the window closing (2026-11-15): resending it reuses its request ID, so the
  // server returns the first receipt instead of storing the announcement twice.
  const [unresolved,setUnresolved]=useState<UnresolvedAnnouncementSend|null>(()=>readUnresolvedAnnouncementSend(announcementStore()));
  const remember=useCallback((send:UnresolvedAnnouncementSend|null)=>{writeUnresolvedAnnouncementSend(announcementStore(),send);setUnresolved(send);},[]);
  const order=useReadOrder(),alive=useAlive(),reconnect=useReconnectKey();
  const refresh=useCallback(async()=>{
    const ticket=order.start();
    try{
      const result=await readCommunityAnnouncements();
      if(alive.current&&order.latest(ticket)){
        setInside(result.inside);setPending(result.pending);setSent(result.sent);setReadError('');
      }
      return true;
    }catch(error){
      if(alive.current&&order.latest(ticket))setReadError(`공지 목록을 불러오지 못했습니다. ${errorText(error)}`);
      return false;
    }
  },[alive,order]);
  usePoll(refresh,15_000,visible,reconnect);

  const send=async(draft:string)=>{
    const text=draft.replace(/\r\n?/g,'\n').trim();
    const requestId=announcementSendId(unresolved,text,()=>crypto.randomUUID());
    remember({id:requestId,text,at:Date.now()});setBusy(true);setError('');
    try{
      await sendCommunityAnnouncement(requestId,text);
      remember(null);
      return true;
    }catch(e){
      // A refusal the database gave stored nothing; anything else may have been stored, so the ID is kept for a resend.
      if(announcementRefusal(errorText(e)))remember(null);
      setError(announcementErrorText(e,'공지 결과를 확인하지 못했습니다. 같은 내용으로 다시 보내면 같은 요청의 결과를 확인합니다.'));
      return false;
    }finally{
      setBusy(false);void refresh();
    }
  };
  const confirm=async(notice:PendingAnnouncement)=>{
    setBusy(true);setError('');
    try{
      await confirmCommunityAnnouncement(notice);
      order.start();
      setPending(items=>items.filter(item=>item.seq!==notice.seq||item.roomId!==notice.roomId));
      await refresh();
    }
    catch(e){setError(announcementErrorText(e,'공지 확인을 기록하지 못했습니다. 다시 시도해 주세요.'));}
    finally{setBusy(false);}
  };
  return <section className="rooms-announcements" aria-label="커뮤니티 공지">
    <button type="button" className="rooms-button" aria-expanded={open} onClick={()=>setOpen(!open)} data-testid="rooms-announcements-toggle">
      공지{pending.length>0&&` · 미확인 ${pending.length}건`}{unresolved&&' · 결과 확인 필요'}
    </button>
    {open&&<div className="rooms-announcements__body">
      {readError&&<p role="alert" className="rooms-hint rooms-hint--error">{readError}</p>}
      {error&&<p role="alert" className="rooms-hint rooms-hint--error">{error}</p>}
      {unresolved&&<div className="rooms-bubble rooms-bubble--mine" data-testid="rooms-announcement-unresolved">
        <p className="rooms-bubble__from">결과를 확인하지 못한 공지 · {roomTime(unresolved.at)}</p>
        <p className="rooms-text">{unresolved.text}</p>
        <div className="rooms-announcements__actions">
          <button type="button" className="rooms-link" disabled={busy||!inside} onClick={()=>void send(unresolved.text)}
            data-testid="rooms-announcement-resend">같은 요청으로 결과 확인</button>
          <button type="button" className="rooms-link" disabled={busy} onClick={()=>remember(null)}>다시 보내지 않고 닫기</button>
        </div>
      </div>}
      {pending.map(notice=><article key={notice.roomId+notice.seq} className="rooms-bubble" data-testid="rooms-announcement-pending">
        <p className="rooms-bubble__from">{communityDeviceLabel(notice.from)} · {roomTime(Date.parse(notice.createdAt))}</p>
        <p className="rooms-text">{notice.text}</p>
        <button type="button" className="rooms-link" disabled={busy} onClick={()=>void confirm(notice)}>확인</button>
      </article>)}
      {sent.map(notice=><article key={notice.seq} className="rooms-bubble rooms-bubble--mine" data-testid="rooms-announcement-sent">
        <p className="rooms-text">{notice.text}</p>
        <ul>{notice.recipients.map(device=><li key={device.participantId}>{communityDeviceLabel(device.name)} · {device.confirmedAt?`확인 ${roomTime(Date.parse(device.confirmedAt))}`:'확인 전'}</li>)}</ul>
      </article>)}
      <RoomComposer record={draft} testid="rooms-announcement-compose" label="전체 기기 공지" placeholder="커뮤니티에 참여한 기기에 공지를 보냅니다."
        maxBytes={AGENT_DIALOGUE_MAX_BODY_BYTES} busy={busy} disabled={!inside} sendLabel="공지 보내기" onSend={send}/>
    </div>}
  </section>;
}

function ChatLine({message,expanded,onToggle}:{message:RemoteCommunityState['messages'][number];expanded:boolean;onToggle:()=>void}){
  const {preview,folded}=communityMessagePreview(message.text),whole=!folded||expanded,kind=COMMUNITY_KIND_LABEL[message.kind];
  return <li className={`rooms-row rooms-chat${message.self?' rooms-chat--mine':''}`} data-testid="rooms-chat-line">
    <div className={`rooms-bubble${message.self?' rooms-bubble--mine':''}`}>
      <p className="rooms-bubble__from">{message.self?'이 기기':message.from}{kind&&<span className="rooms-badge">{kind}</span>}</p>
      <p className="rooms-text">{whole?message.text:preview}{whole&&message.truncated?' …':''}</p>
      {folded&&<button type="button" className="rooms-link" aria-expanded={whole} onClick={onToggle}>{whole?'접기':'전체 보기'}</button>}
    </div>
  </li>;
}

function FanoutCard({fanout,now,acting,listed,focused,onAct}:{fanout:OpsSentFanout;now:number;acting:string|null;listed:ReadonlySet<string>;focused?:boolean;
  onAct:(key:string,request:Record<string,unknown>,fanoutId:string)=>void}){
  const view=fanoutView(fanout,now),busy=acting!==null;
  // The same fanoutId to one device: its derived request ID is the one it was (or would have been) asked under.
  const askOne=(endpointId:string)=>onAct(fanout.fanoutId+endpointId+'ask',{operation:'ask',fanoutId:fanout.fanoutId,question:fanout.question,endpointIds:[endpointId]},fanout.fanoutId);
  return <li className={`rooms-row rooms-fanout${focused?' rooms-row--focus':''}`} data-testid="rooms-fanout" data-fanout={fanout.fanoutId} data-focused={focused?'true':undefined}>
    <div className="rooms-bubble rooms-bubble--mine"><p className="rooms-bubble__from" data-testid="rooms-fanout-to">{fanout.targets?.length?`${fanout.devices.length?fanout.devices.map(d=>communityDeviceShortName(d.displayName)).join(', '):`${fanout.targets.length}대`}에 물음`:'모든 OPS에 물음'}</p><p className="rooms-text">{fanout.question}</p><time>{roomTime(fanout.createdAt)}</time></div>
    <div className="rooms-reply">
      <p className="rooms-reply__label"><Tone tone={view.tone}>{view.label}</Tone></p>
      {view.note&&<p className="rooms-reply__note">{view.note}</p>}
      {fanout.devices.length>0&&<ul className="rooms-fanout__devices">{fanout.devices.map(d=>{
        const dv=fanoutDeviceView(d),key=fanout.fanoutId+d.endpointId;
        return <li key={d.endpointId} data-testid="rooms-fanout-device" data-endpoint={d.endpointId}>
          <p className="rooms-reply__label">{communityDeviceLabel(d.displayName||'')} · <Tone tone={dv.tone}>{dv.label}</Tone></p>
          {d.receipt?.message&&<p>{d.receipt.message}</p>}
          {d.receipt?.result&&<p className="rooms-text rooms-reply__result">{d.receipt.result}</p>}
          {d.receipt?.evidence&&<p className="rooms-text rooms-reply__evidence">근거: {d.receipt.evidence}</p>}
          {dv.note&&<p className="rooms-reply__note">{dv.note}</p>}
          {fanout.asked&&(dv.canCheck||dv.canReask&&listed.has(d.endpointId))&&<div className="rooms-reply__actions">
            {dv.canCheck&&<button type="button" className="rooms-button" disabled={busy} data-testid="rooms-fanout-check"
              onClick={()=>onAct(key,{operation:'ask-wait',fanoutId:fanout.fanoutId,endpointIds:[d.endpointId],timeoutMs:0},fanout.fanoutId)}>
              {acting===key?'확인 중…':'같은 요청 확인'}</button>}
            {dv.canReask&&listed.has(d.endpointId)&&<button type="button" className="rooms-button" disabled={busy} data-testid="rooms-fanout-reask"
              onClick={()=>askOne(d.endpointId)}>{acting===key+'ask'?'보내는 중…':'같은 질문 다시 보내기'}</button>}
          </div>}
        </li>;})}</ul>}
      {fanout.skipped.length>0&&<div className="rooms-fanout__skipped" data-testid="rooms-fanout-skipped"><p className="rooms-reply__label">묻지 않은 기기</p>
        <ul>{fanout.skipped.map(s=><li key={s.endpointId}>{communityDeviceLabel(s.displayName||'')}: {s.message}
          {fanout.asked&&fanoutSkipCanAsk(s)&&listed.has(s.endpointId)&&<button type="button" className="rooms-button rooms-fanout__skip-ask" disabled={busy}
            data-testid="rooms-fanout-skip-ask" onClick={()=>askOne(s.endpointId)}>{acting===fanout.fanoutId+s.endpointId+'ask'?'보내는 중…':'이 기기에도 묻기'}</button>}</li>)}</ul></div>}
      {view.canResend&&<div className="rooms-reply__actions"><button type="button" className="rooms-button" disabled={busy} data-testid="rooms-fanout-resend"
        onClick={()=>onAct(fanout.fanoutId,{operation:'ask',fanoutId:fanout.fanoutId,question:fanout.question},fanout.fanoutId)}>
        {acting===fanout.fanoutId?'보내는 중…':'같은 질문 다시 보내기'}</button></div>}
    </div>
  </li>;
}

