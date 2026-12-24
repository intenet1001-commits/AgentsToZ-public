import React,{useCallback,useEffect,useId,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {ClipboardList,List,MessageSquare,Monitor,RefreshCw,Users} from 'lucide-react';
import type {MobileWorkspaceRequest,MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {communityMessageTime,createRemoteCommunityDeviceReader,REMOTE_COMMUNITY_MESSAGE_LIMIT,REMOTE_COMMUNITY_HISTORY_LIMIT,mergeRemoteCommunityMessages,remoteCommunityWorkroomUnavailable,type RemoteCommunityDevice,type RemoteCommunityState} from './remoteCommunity';
import {COMMUNITY_KIND_LABEL,communityMessagePreview} from './communityMessageView';
import {communityControlSentences} from './communityControlFailureText';
import {communityFailureOnPhone} from './remoteControlScreenText';
import {remoteCommunityTell,remoteCommunityTwinNote,remoteCommunityTwins} from './remoteCommunityTwins';
import {PHONE_FLOAT_SELECTOR,PHONE_ROOM_ALL,observePhoneRoomOwners,phoneCommunityRooms,phoneDeviceRoomKey,phoneRoomHistoryUncertain,phoneRoomAtNewest,phoneRoomMessages,phoneRoomInitials,phoneRoomRevealScroll,phoneRoomSummaries,phoneRoomTone,phoneSeenDevices,type PhoneCommunityRoom,type PhoneRoomOwners} from './remoteCommunityRooms';
import {cornerFloatTop} from './cornerFloatClearance';
import {RemoteRoomTaskResults,useRemoteRoomTasks} from './RemoteRoomTasks';
import {RequestAlertsSwitch,requestAlertsSender} from './RequestLadderView';
import {forgetHallQuestion,hallQuestionReceiptKey,readHallQuestionReceipt,rememberHallQuestion} from './remoteHallQuestionReceipt';
import {RemoteDeviceRoomComposer,emptyDeviceRoomPost,type DeviceRoomPostState} from './RemoteDeviceRoomComposer';
import {communityDeviceLabel,communityDeviceShortName} from './workroomDeviceLabel';
import {commonMemoryUuid} from './commonMemoryCrypto';
import {workroomEffortUnsupported} from './workroomEffortView';
import {REMOTE_COMMUNITY_ASK_ACTION,REMOTE_COMMUNITY_ASK_COST,REMOTE_COMMUNITY_ASK_CUT,REMOTE_COMMUNITY_ASK_HINT,REMOTE_COMMUNITY_ASK_MAX_BYTES,
  REMOTE_COMMUNITY_ASK_NOTE,REMOTE_COMMUNITY_ASK_SEND,REMOTE_COMMUNITY_ASKS_ACTION,remoteCommunityAskQuestion,type RemoteCommunityAsk} from './remoteCommunityAsks';
import {REMOTE_ROOM_POST_ACTION,REMOTE_ROOM_POST_OLDER_MAC,remoteRoomPostRequest,remoteRoomPostTaskLine,type RemoteRoomPostMode,type RemoteRoomPostTask} from './remoteRoomPost';
import {applyMention,mentionSuggestions,routePreview,routeRoomPost,routerDevicesFromControlList} from './agentstozRoomRouter';

const MAC_COMMUNITY_SENTENCES=communityControlSentences();

/**
 * 휴대폰의 「아젠투지 대화」 — Mac의 「아젠투지 대화」 창과 같은 「전체방 + 기기별 방」(2026-11-08, 휴대폰 감사: 「커뮤니티」와
 * 「아젠투지 단톡방」 두 칸이 같은 것을 다른 이름으로 불렀다. 이제 한 칸이고 이름은 Mac과 같다).
 *
 * Mac 화면과 역할이 다르다: **입장·나가기는 여기 없다**(Mac의 「아젠투지 설정」에서만 한다). 휴대폰은
 * 이미 들어와 있는 방을 보고, 읽고, 다른 기기의 워크룸으로 건너간다.
 *
 * **잡담 보내기 칸은 없다**(2026-11-08, Mac 전체방과 같은 결정 — 「이모든것의 사용자는 나뿐이니 '대화'는 필요없는거아님?」,
 * 그 뒤 「모바일버전도 … 불필요버튼은 제거하고」). 모든 기기가 한 사람의 것이라 단톡방에 남긴 한 줄은 다른 Mac 앞의 같은
 * 사람에게만 갔고, 어떤 AI도 깨우지 않았다. 작업은 「작업 맡기기」(기기 채널에서 프로젝트를 골라 업무 스레드로 맡기는 화면,
 * `CommunityWorkspace`)에서 맡긴다 — 기기 방에서는 그 기기로 바로 열린다. Mac 쪽 `community.send`는 옛 휴대폰을 위해 그대로 둔다.
 *
 * 전체방에서 질문하거나 작업을 맡기면 연결한 Mac이 `room.post`로 대상과 선임을 결정한다. `community.asks`는
 * 여러 기기에 물은 최근 질문과 기기별 답을 읽는다. 예전 Mac은 `community.ask`로 대상 없는 질문을 받고, 읽기만 지원하는
 * Mac에서는 전송 칸을 숨긴다. 미확정 요청을 다시 보낼 때는 같은 ID를 쓴다.
 */
export interface RemoteCommunityPanelProps {
  taskStorageKey?:string;
  /** 이 Mac의 OPS 프로젝트 control id. 없으면 아젠투지 대화를 쓸 수 없다(권한 범위 밖). */
  opsTargetId?:string;
  /**
   * 그 Mac의 프로젝트 목록을 아직 다 받지 못해 OPS가 있는지 모른다(src/remoteCommunityOpsTarget.ts, R1 2026-11-10).
   * 그동안은 「받고 있습니다」 — 「허용되지 않았습니다」는 목록을 다 받고도 OPS가 없을 때만이다.
   */
  opsPending?:boolean;
  /** The bounded project-list read failed. First retry the connected Mac instead of asking an unknown OPS. */
  opsListRetry?:()=>void;
  visible:boolean;
  online:boolean;
  /**
   * Mac이 `workspace-v1`을 광고하는지. 옛 Mac이면 업데이트 안내만 보인다.
   * `null` — 아직 모른다(연결 전·기능 확인 전·세션이 닫힌 뒤). 모르는 것을 「업데이트 필요」로 말하지 않는다.
   */
  available:boolean|null;
  transport(request:MobileWorkspaceRequest):Promise<MobileWorkspaceResult>;
  /** 다른 아젠투지의 워크룸으로 건너간다. */
  onDriveDevice(device:RemoteCommunityDevice):void;
  /** 워크룸의 「기기」 줄이 같은 목록을 쓰도록 올려 준다. */
  onDevices?(devices:RemoteCommunityDevice[]):void;
  /** 연결한 Mac의 이름 — Mac이 보낸 커뮤니티 거절 문장의 「이 기기」를 휴대폰 쪽에서 그 Mac으로 바꿔 말한다. */
  hostName?:string|null;
  /**
   * 「작업 맡기기」 — 기기 채널에서 프로젝트를 골라 업무 스레드로 맡기는 화면으로 건너간다. 기기 방에서는 그 기기(`device`)로,
   * 전체방에서는 `null`(연결한 Mac부터). 없으면 버튼 없이 방만 보인다.
   */
  onGiveTask?(device:RemoteCommunityDevice|null):void;
  onOpenOpsVoice?():void;
}

const POLL_MS=12_000;
const IDLE_ASK_POLL_MS=30_000;

interface PendingHallSend {
  id:string;
  text:string;
  mode:RemoteRoomPostMode;
  action:typeof REMOTE_COMMUNITY_ASK_ACTION|typeof REMOTE_ROOM_POST_ACTION;
  draftRevision:number;
  targetRefs?:string;
}

/**
 * `opsReceiveReady` means the PC is approved to take OPS work, not that it is on or reachable (2026-12-06, F5): 2호 read
 * 「OPS 수신 가능」 while no route reached it. The phone has no route evidence (no DTO key), so it says only what it knows;
 * the Mac's own window adds 「연결 확인 전」 or 「대화 연결 없음」 from its sends.
 */
export const REMOTE_COMMUNITY_APPROVED_BADGE='Windows · 작업 받기 승인됨';
/** Under an approved Windows PC's room: approved is not online, and a send that cannot reach it is not sent. */
export const REMOTE_COMMUNITY_WINDOWS_APPROVED_NOTE='이 Windows PC는 작업을 받도록 승인돼 있습니다. 켜져 있는지와 연결은 보낼 때 확인하고, 닿지 않으면 보내지 않았다고 알려 드립니다.';
export function receiveBadge(device:Pick<RemoteCommunityDevice,'platform'|'opsReceiveReady'>|null|undefined):string|null {
  if(device?.opsReceiveReady)return device.platform==='win32'?REMOTE_COMMUNITY_APPROVED_BADGE:'작업 받기 승인됨';
  return remoteCommunityWorkroomUnavailable(device)?'수신 준비 중':null;
}

/** 보내기 칸 자리의 한 줄 — 이 방이 무엇을 보여 주는지, 작업은 어디서 맡기는지. */
export const REMOTE_COMMUNITY_READ_ONLY_NOTE='전체방은 기기들이 남긴 글(빌드 기록·AI가 남긴 글)을 봅니다. 작업은 「작업 맡기기」에서 기기의 프로젝트를 골라 맡깁니다.';
/**
 * 「작업 맡기기」 opens on the connected Mac's own channel, which needs neither the community nor an OPS scope (the
 * `communityChannels` host entry rides `workroomTransport` with this phone's projects). Before 2026-11-08 the phone reached
 * it through its own 「커뮤니티」 pane; once that pane became the rooms, a Mac outside the community or without OPS left the
 * phone no way to give its own Mac work (review 2026-11-09). These two states keep that one entry.
 */
export const REMOTE_COMMUNITY_OWN_MAC_NOTE='이 Mac의 프로젝트에는 「작업 맡기기」로 바로 작업을 맡길 수 있습니다.';
/** 휴대폰 「아젠투지 대화」의 이름 — Mac의 창 이름과 같다(src/AgentsToZRoomsApp.tsx). */
export const REMOTE_ROOMS_TITLE='아젠투지 대화';
const emptyState:RemoteCommunityState={inside:false,roomId:null,unread:0,members:[],devices:[],messages:[],nextSeq:0};

export function RemoteCommunityPanel({taskStorageKey='',opsTargetId,opsPending,opsListRetry,visible,online,available,transport,onDriveDevice,onDevices,hostName,onGiveTask,onOpenOpsVoice}:RemoteCommunityPanelProps){
  const [state,setState]=useState<RemoteCommunityState|null>(null);
  const [error,setError]=useState('');
  /** Messages opened with 「전체 보기」, by seq. */
  const [expanded,setExpanded]=useState<ReadonlySet<number>>(()=>new Set());
  // 커서는 ref에 둔다 — 폴링 effect가 커서에 매이면 메시지가 올 때마다 다시 시작한다.
  const cursor=useRef(0);
  // 부모가 인라인 람다를 넘겨도 폴링이 다시 시작되지 않게 ref로 고정한다.
  const report=useRef(onDevices);report.current=onDevices;
  // 「전체방 + 기기별 방」(2026-11-08): rooms come from the device list on every read; a device seen earlier on this
  // A device seen here keeps its room if it leaves (src/remoteCommunityRooms.ts).
  const [selection,setSelection]=useState<{key:string;name:string;ref:string|null}>({key:PHONE_ROOM_ALL,name:'전체방',ref:null});
  const roomKey=selection.key;
  const [roomOwners,setRoomOwners]=useState<PhoneRoomOwners>(()=>new Map());
  // 「방 목록」 (PLAN §11 M2): every room as an Orca-style row. Opening the rooms still lands on 전체방's newest line.
  const [listOpen,setListOpen]=useState(false);
  // Devices under one name key (src/remoteCommunityTwins.ts). Written exactly alike, they share this room's key and the room
  // cannot say which one it is: nothing is sent from it. Written differently (「아젠투지2호」·「아젠투지 2호」), each keeps its own
  // room and its own ref, with a warning that says which one this is.
  const roomTwins=(name:string)=>remoteCommunityTwins(state?.devices??[],name);
  const duplicateOpsName=(name:string)=>(roomTwins(name)?.identical??0)>1;
  const selectRoom=(room:PhoneCommunityRoom)=>{
    const ref=duplicateOpsName(room.name)?null:room.device?.ref??null;
    setSelection({key:room.key,name:room.name,ref});setListOpen(false);
  };
  const [seen,setSeen]=useState<string[]>([]);
  const [devicePosts,setDevicePosts]=useState<Record<string,DeviceRoomPostState>>({});
  // 「모든 OPS에 묻기」: the connected Mac's newest questions as cards. `asksSupported` — null until the Mac answers or refuses.
  const [asks,setAsks]=useState<RemoteCommunityAsk[]|null>(null);
  const [checkedAsk,setCheckedAsk]=useState<RemoteCommunityAsk|null>(null);
  const exactAskSupported=useRef(true);
  const [asksSupported,setAsksSupported]=useState<boolean|null>(null);
  const [askDraft,setAskDraft]=useState('');
  /** 'send' for the composer, a fanoutId for a card's 「같은 질문 다시 보내기」. */
  const [askBusy,setAskBusy]=useState<string|null>(null);
  const [askError,setAskError]=useState('');
  const [askReadError,setAskReadError]=useState('');
  const [askReading,setAskReading]=useState(false);
  // Keep the original request separate from whatever the person types while its receipt is unconfirmed.
  const pendingAsk=useRef<PendingHallSend|null>(null);
  const askDraftRevision=useRef(0);
  const receiptKey=useMemo(()=>hallQuestionReceiptKey(taskStorageKey,opsTargetId),[taskStorageKey,opsTargetId]);
  const [restoredQuestion,setRestoredQuestion]=useState<string|null>(null);
  useLayoutEffect(()=>{setRestoredQuestion(readHallQuestionReceipt(receiptKey));},[receiptKey]);
  const forgetQuestion=useCallback((id:string)=>{
    forgetHallQuestion(receiptKey,id);
    setRestoredQuestion(current=>current===id?null:current);
  },[receiptKey]);
  const rememberQuestion=(id:string)=>{
    rememberHallQuestion(receiptKey,id);
    setRestoredQuestion(null);
  };
  // 전체방 post (PLAN P3, src/remoteRoomPost.ts): @ picks devices, 질문/작업 picks how; the Mac routes it. null until a Mac
  // answers `room.post`; false once it refused the action (an older Mac: @ posts wait for its update).
  const [postMode,setPostMode]=useState<RemoteRoomPostMode>('ask');
  const [postSupported,setPostSupported]=useState<boolean|null>(null);
  const [taskReceipt,setTaskReceipt]=useState<RemoteRoomPostTask|null>(null);
  const tasks=useRemoteRoomTasks(taskStorageKey,opsTargetId,visible&&online&&available===true&&state?.inside===true&&roomKey===PHONE_ROOM_ALL&&!listOpen,transport);
  const pendingReceipt=taskReceipt&&!tasks.tasks.some(task=>task.requestId===taskReceipt.requestId)?taskReceipt:null;
  const readingAsks=useRef(false);
  const sendingAsk=useRef(false),askRevision=useRef(0);
  const activeOpsTarget = useRef(opsTargetId);
  useLayoutEffect(() => {
    activeOpsTarget.current = opsTargetId;
    return () => { activeOpsTarget.current = undefined; };
  }, [opsTargetId]);
  // The pairing and confirmed OPS binding key this panel. A missing catalog page keeps the draft and receipt.
  useLayoutEffect(() => () => { askRevision.current++; }, []);
  useEffect(()=>{
    if(taskReceipt&&!pendingReceipt)setTaskReceipt(null);
  },[taskReceipt,pendingReceipt]);
  const finishPending=useCallback((pending:PendingHallSend)=>{
    if(pendingAsk.current?.id!==pending.id)return;
    pendingAsk.current=null;
    forgetQuestion(pending.id);
    setAskError('');
    if(askDraftRevision.current===pending.draftRevision)setAskDraft('');
  },[forgetQuestion]);
  useEffect(()=>{
    const pending=pendingAsk.current;
    if(askBusy===null&&pending&&tasks.tasks.some(task=>task.requestId===pending.id))finishPending(pending);
    if(restoredQuestion&&tasks.tasks.some(task=>task.requestId===restoredQuestion))forgetQuestion(restoredQuestion);
  },[askBusy,tasks.tasks,finishPending,restoredQuestion,forgetQuestion]);

  const [readDevices]=useState(()=>createRemoteCommunityDeviceReader(true,true));
  const call=useCallback(async(action:'community.status'|'community.read',extra:Record<string,unknown>={})=>{
    if(!opsTargetId||activeOpsTarget.current!==opsTargetId)throw new Error('이 기기에 아젠투지 총괄(OPS) 프로젝트가 허용되지 않았습니다. Mac에서 범위를 허용하세요.');
    const result=await readDevices(options=>transport({operation:'workspace',requestId:commonMemoryUuid(),targetId:opsTargetId,
      workspace:{action,...extra,...options}} as MobileWorkspaceRequest));
    const community=result.community??emptyState;
    if(activeOpsTarget.current!==opsTargetId)return community;
    // ⚠️ 응답의 messages는 **커서 뒤의 새 것**뿐이다. 그대로 덮어쓰면 따라잡은 뒤의 폴링 한 번에
    // 화면이 비어 「메시지가 사라졌다」가 된다. 그래서 가진 것에 더하고 최근 몇 건만 남긴다.
    setState(prior=>({...community,messages:mergeRemoteCommunityMessages(prior?.messages??[],community.messages,REMOTE_COMMUNITY_HISTORY_LIMIT)}));
    setRoomOwners(prior=>observePhoneRoomOwners(prior,community.devices));
    // A renamed endpoint can move the selection. Reusing its old name never selects another recipient.
    setSelection(prior=>{
      const selected=community.devices.find(device=>device.ref===prior.ref);
      if(!selected)return prior;
      const name=communityDeviceLabel(selected.name);
      return name===prior.name?prior:{...prior,name,key:phoneDeviceRoomKey(name)};
    });
    report.current?.(community.devices);
    setSeen(prior=>{const next=phoneSeenDevices(prior,community.devices);return next.length===prior.length&&next.at(-1)===prior.at(-1)?prior:next;});
    if(community.nextSeq>cursor.current)cursor.current=community.nextSeq;
    return community;
  },[opsTargetId,transport,readDevices]);

  // Reads only skip overlapping themselves.
  const reading=useRef(false);
  const roomVisible = useRef(false);
  const refresh = useCallback(async (action: 'community.status' | 'community.read' = 'community.read') => {
    if (reading.current) return;
    reading.current = true;
    try {
      // A busy room can have several five-line pages. The first read is already the host's newest tail.
      // Bound the burst and leave the encrypted transport available for a tap between reads.
      for (let page = 0; page < 3; page++) {
        const after = cursor.current;
        const community = await call(action, action === 'community.read' ? {afterSeq: after} : {});
        if (action !== 'community.read' || after === 0 || community.nextSeq <= after ||
            community.messages.length < REMOTE_COMMUNITY_MESSAGE_LIMIT || !roomVisible.current || document.hidden) break;
      }
      setError('');
    } catch (error) {
      setError(error instanceof Error ? error.message : '아젠투지 대화를 확인하지 못했습니다.');
    } finally {
      reading.current = false;
    }
  }, [call]);

  useEffect(() => {
    if (!visible || !online || !available || !opsTargetId) return;
    roomVisible.current = true;
    const readVisibleRoom = () => { if (!document.hidden) void refresh(); };
    readVisibleRoom();
    const timer = setInterval(readVisibleRoom, POLL_MS);
    document.addEventListener('visibilitychange', readVisibleRoom);
    return () => {
      roomVisible.current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', readVisibleRoom);
    };
  }, [visible, online, available, opsTargetId, refresh]);

  // Not `crypto.randomUUID()`: a LAN WebKit page on an HTTP origin has secure random bytes but no randomUUID.
  const askCall=useCallback(async(workspace:Record<string,unknown>)=>{
    if(!opsTargetId||activeOpsTarget.current!==opsTargetId)throw new Error('이 기기에 아젠투지 총괄(OPS) 프로젝트가 허용되지 않았습니다. Mac에서 범위를 허용하세요.');
    const result=await transport({operation:'workspace',requestId:commonMemoryUuid(),targetId:opsTargetId,workspace} as MobileWorkspaceRequest);
    if(activeOpsTarget.current!==opsTargetId)throw new Error('모바일 작업 권한이 변경되었습니다.');
    if(result.action!==workspace.action||!result.communityAsks)throw new Error('질문 기록 응답을 확인하지 못했습니다.');
    return result.communityAsks.asks;
  },[opsTargetId,transport]);
  const applyAsks=useCallback((list:RemoteCommunityAsk[],exactId?:string)=>{
    if(exactId){
      const receipt=list.find(ask=>ask.fanoutId===exactId);
      if(receipt){setCheckedAsk(receipt);forgetQuestion(receipt.fanoutId);}
    }else{
      setAsks(list);
      setCheckedAsk(prior=>prior?list.find(ask=>ask.fanoutId===prior.fanoutId)??prior:null);
    }
    setAsksSupported(true);
    // An ask whose answer was lost shows up in a later read: its draft is done then too.
    const pending=pendingAsk.current;
    if(pending&&list.some(a=>a.fanoutId===pending.id))finishPending(pending);
  },[finishPending,forgetQuestion]);
  const refreshAsks=useCallback(async(fanoutId?:string,requireExact=false)=>{
    if(readingAsks.current||sendingAsk.current||requireExact&&!exactAskSupported.current)return;
    readingAsks.current=true;setAskReading(true);
    const revision=askRevision.current;
    let exactId=exactAskSupported.current?fanoutId:undefined;
    try{
      const recent={action:REMOTE_COMMUNITY_ASKS_ACTION};
      const list=exactId?await askCall({...recent,fanoutId:exactId}).catch((error:unknown)=>{
        if(!workroomEffortUnsupported(error))throw error;
        exactAskSupported.current=false;
        if(requireExact)throw error;
        exactId=undefined;
        return askCall(recent);
      }):await askCall(recent);
      if(revision!==askRevision.current)return;
      if(exactId&&(list.length>1||list.some(ask=>ask.fanoutId!==exactId)))throw Error('원래 질문과 다른 영수증을 받았습니다.');
      applyAsks(list,exactId);setAskReadError('');
    }catch(e){
      if(revision!==askRevision.current)return;
      if(requireExact&&workroomEffortUnsupported(e))return;
      if(workroomEffortUnsupported(e)){setAsksSupported(false);setAsks(null);setCheckedAsk(null);setAskReadError('');}
      else setAskReadError(e instanceof Error?e.message:'모든 OPS에 묻기 기록을 확인하지 못했습니다.');
    }finally{readingAsks.current=false;setAskReading(false);}
  },[askCall,applyAsks]);
  const sendAsk=async(again?:RemoteCommunityAsk,retry?:PendingHallSend)=>{
    if(sendingAsk.current)return;
    let question:string;
    const text=again?.question??retry?.text??askDraft;
    if(new TextEncoder().encode(text.trim()).length>REMOTE_COMMUNITY_ASK_MAX_BYTES){setAskError('질문이 너무 깁니다. 줄여서 다시 보내 주세요.');return;}
    try{question=remoteCommunityAskQuestion(text);}catch(e){setAskError(e instanceof Error?e.message:'질문을 확인하세요.');return;}
    const fanoutId=again?.fanoutId??retry?.id??commonMemoryUuid();
    if(!again){
      pendingAsk.current=retry??{id:fanoutId,text:question,mode:'ask',action:REMOTE_COMMUNITY_ASK_ACTION,draftRevision:askDraftRevision.current};
      rememberQuestion(fanoutId);
    }
    const revision=++askRevision.current;
    sendingAsk.current=true;
    setAskBusy(again?fanoutId:'send');setAskError('');
    try{
      const list=await askCall({action:REMOTE_COMMUNITY_ASK_ACTION,fanoutId,question});
      if(revision===askRevision.current){
        if(!again&&list.some(ask=>ask.fanoutId===fanoutId))reveal.current=fanoutId;
        applyAsks(list);setAskReadError('');
      }
    }catch(e){
      if(revision!==askRevision.current)return;
      const message=e instanceof Error?e.message:'모든 OPS에 묻지 못했습니다.';
      if(!again&&message.endsWith('보내지 않았습니다.')){pendingAsk.current=null;forgetQuestion(fanoutId);}
      setAskError(message);
    }finally{sendingAsk.current=false;setAskBusy(null);}
  };

  const devices=state?.devices;
  const rooms=useMemo(()=>phoneCommunityRooms(devices??[],seen),[devices,seen]);
  // The phone has opaque device refs. The Mac resolves the original post with its current roster and seats.
  const routerDevices=useMemo(()=>routerDevicesFromControlList((devices??[]).map(device=>({
    endpointId:device.ref,displayName:device.name,kind:device.kind,platform:device.platform,opsReceiveReady:device.opsReceiveReady,
  })),Date.now()),[devices]);
  const draft=askDraft.trim();
  const explicit=draft.startsWith('@');
  const draftRoute=useMemo(()=>explicit?routeRoomPost({text:draft,devices:routerDevices,mode:postMode}):null,[explicit,draft,routerDevices,postMode]);
  const mentionChips=useMemo(()=>mentionSuggestions(askDraft,routerDevices),[askDraft,routerDevices]);
  const typingMention=mentionChips.length>0&&/@[^\s,@]*$/.test(askDraft);
  const legacyAsk=!explicit&&postMode==='ask';
  const needsNewHost=postSupported===false&&!legacyAsk;
  const routeHintId=useId();
  const routeLine=!draft||typingMention?null:draftRoute?routePreview(draftRoute)
    :postMode==='ask'?(postSupported===false?'응답 가능한 OPS 전체에 묻습니다.':'선임을 지정했으면 선임에게, 지정하지 않았으면 응답 가능한 OPS 전체에 묻습니다.')
    :'선임에게 맡깁니다. 선임을 지정하지 않았다면 @로 기기 한 대를 부르세요.';
  const routeHint=needsNewHost?REMOTE_ROOM_POST_OLDER_MAC:routeLine;
  const askEveryone=(postSupported===false&&legacyAsk)||(draftRoute?.ok&&draftRoute.all);
  const sendLabel=postMode==='task'?'작업 맡기기':askEveryone?REMOTE_COMMUNITY_ASK_SEND:'묻기';
  const sendPost=async(retry?:PendingHallSend)=>{
    const text=retry?.text??draft;
    const mode=retry?.mode??postMode;
    if(sendingAsk.current||!text)return;
    if(new TextEncoder().encode(text).length>REMOTE_COMMUNITY_ASK_MAX_BYTES){setAskError('글이 너무 깁니다. 줄여서 다시 보내 주세요.');return;}
    const named=text.startsWith('@');
    const route=!retry?draftRoute:named?routeRoomPost({text,devices:routerDevices,mode}):null;
    const targetRefs=route?.ok?route.targets.map(target=>target.endpointId).sort().join('\n'):undefined;
    if(retry?.targetRefs!==undefined&&targetRefs!==retry.targetRefs){setAskError('수신 기기가 바뀌었습니다. Mac에서 원래 요청을 확인하세요.');return;}
    if(!retry&&route&&!route.ok){setAskError(route.message);return;}
    // An older Mac can take a new unaddressed question through its original API.
    if(postSupported===false&&!retry){if(legacyAsk){await sendAsk();return;}setAskError(REMOTE_ROOM_POST_OLDER_MAC);return;}
    const postId=retry?.id??commonMemoryUuid();
    let request:ReturnType<typeof remoteRoomPostRequest>;
    try{request=remoteRoomPostRequest({postId,text,postMode:mode});}catch(e){setAskError(e instanceof Error?e.message:'글을 확인하세요.');return;}
    const pending=retry??{id:postId,text,mode,action:REMOTE_ROOM_POST_ACTION,draftRevision:askDraftRevision.current,targetRefs};
    pendingAsk.current=pending;
    const revision=++askRevision.current;
    sendingAsk.current=true;setAskBusy('send');setAskError('');
    // The Mac can accept this task before the phone receives an answer. Keep its ID before handing it off.
    if(mode==='task'||!named)tasks.remember(postId);
    let fallback=false;
    try{
      if(!opsTargetId||activeOpsTarget.current!==opsTargetId)throw new Error('이 기기에 아젠투지 총괄(OPS) 프로젝트가 허용되지 않았습니다. Mac에서 범위를 허용하세요.');
      if(mode==='ask')rememberQuestion(postId);
      const result=await transport({operation:'workspace',requestId:commonMemoryUuid(),targetId:opsTargetId,workspace:{action:REMOTE_ROOM_POST_ACTION,...request}} as MobileWorkspaceRequest);
      if(revision!==askRevision.current)return;
      setPostSupported(true);
      if(result.roomPost){
        if(result.roomPost.requestId!==postId)throw Error('받은 작업 영수증이 원래 요청과 다릅니다.');
        tasks.remember(postId);
        finishPending(pending);setTaskReceipt(result.roomPost);
        tasks.watch(postId);
      }
      else{tasks.forget(postId);const list=result.communityAsks?.asks??[];if(list.some(a=>a.fanoutId===postId))reveal.current=postId;applyAsks(list);setAskReadError('');}
    }catch(e){
      if(revision!==askRevision.current)return;
      if(workroomEffortUnsupported(e)){
        setPostSupported(false);
        // A retry must not change the original operation, even if this host now refuses it.
        if(retry)setAskError('연결한 Mac에서 재전송을 지원하지 않습니다. 원래 요청의 상태를 확인하세요.');
        else{
          tasks.forget(postId);pendingAsk.current=null;forgetQuestion(postId);
          if(legacyAsk)fallback=true;else setAskError(REMOTE_ROOM_POST_OLDER_MAC);
        }
      }else{
        const message=e instanceof Error?e.message:'전체방에 보내지 못했습니다.';
        if(message.endsWith('보내지 않았습니다.')){tasks.forget(postId);pendingAsk.current=null;forgetQuestion(postId);}
        setAskError(message);
      }
    }finally{sendingAsk.current=false;setAskBusy(null);}
    if(fallback)await sendAsk();
  };
  const room=rooms.find(item=>item.key===roomKey)??{key:roomKey,name:selection.name,device:null,left:true};
  const deviceRoom=room.key!==PHONE_ROOM_ALL;
  const needsSelection=!!room.device&&room.device.ref!==selection.ref;
  const uncertainHistory=deviceRoom&&phoneRoomHistoryUncertain(roomOwners,room.name);
  const roomMessages=useMemo(()=>needsSelection?[]:phoneRoomMessages(state?.messages??[],room,rooms,roomOwners),
    [needsSelection,state?.messages,room,rooms,roomOwners]);
  const unsupportedDevice=remoteCommunityWorkroomUnavailable(room.device);
  const windowsOpsReady=room.device?.opsReceiveReady===true;
  const duplicateDeviceName=duplicateOpsName(room.name);
  const twins=deviceRoom&&!room.left?roomTwins(room.name):null;
  const twinNote=twins&&!duplicateDeviceName&&room.device?remoteCommunityTwinNote(room.device,twins):null;
  const devicePostTarget=room.device?.kind==='ops'&&!needsSelection&&!unsupportedDevice&&!duplicateDeviceName?room.device:null;
  const hallOpen=visible&&online&&available===true&&!!opsTargetId&&state?.inside===true&&!deviceRoom&&!listOpen&&asksSupported!==false;
  const unconfirmed=askBusy===null?pendingAsk.current:null;
  const pendingQuestionId=unconfirmed?.mode==='ask'?unconfirmed.id:undefined;
  const restoredId=unconfirmed?null:restoredQuestion;
  const exactRestoredId=exactAskSupported.current?restoredId:null;
  const recoveryId=pendingQuestionId??exactRestoredId??(checkedAsk&&!checkedAsk.settled?checkedAsk.fanoutId:undefined);
  const checkingReceipt=unconfirmed?.mode==='task'?tasks.busy:askReading;
  const checkHallSend=(pending:PendingHallSend)=>{
    if(pending.mode==='ask')void refreshAsks(pending.id);
    if(pending.action===REMOTE_ROOM_POST_ACTION&&(pending.mode==='task'||!pending.text.startsWith('@')))void tasks.refresh(pending.id);
  };
  const waiting=!!recoveryId||asks?.some(a=>!a.settled)===true;
  useEffect(()=>{
    if(!hallOpen)return;
    let active=true;
    const refreshVisible=async()=>{
      if(document.hidden)return;
      await refreshAsks();
      if(active&&restoredId&&!document.hidden)await refreshAsks(restoredId,true);
    };
    void refreshVisible();
    document.addEventListener('visibilitychange',refreshVisible);
    return ()=>{active=false;document.removeEventListener('visibilitychange',refreshVisible);};
  },[hallOpen,refreshAsks,restoredId]);
  // When the send reply is lost, look up the original question without waiting for the idle poll or sending it again.
  useEffect(()=>{
    if(hallOpen&&pendingQuestionId&&!document.hidden)void refreshAsks(pendingQuestionId);
  },[hallOpen,pendingQuestionId,refreshAsks]);
  // Keep watching a recovered question while refreshing the recent hall list separately.
  useEffect(()=>{
    if(!hallOpen)return;
    let active=true;
    const timer=setInterval(()=>{
      if(document.hidden)return;
      void refreshAsks(recoveryId,!!restoredId&&recoveryId===restoredId).then(()=>{
        if(active&&recoveryId&&(exactAskSupported.current||restoredId)&&!document.hidden)void refreshAsks();
      });
    },waiting?POLL_MS:IDLE_ASK_POLL_MS);
    return ()=>{active=false;clearInterval(timer);};
  },[hallOpen,recoveryId,waiting,refreshAsks,restoredId]);
  const hallAsks=useMemo(()=>{
    if(deviceRoom)return null;
    if(checkedAsk&&!asks?.some(ask=>ask.fanoutId===checkedAsk.fanoutId))return [...asks??[],checkedAsk];
    return asks;
  },[asks,checkedAsk,deviceRoom]);
  const timeline=useMemo(()=>[
    ...roomMessages.map(message=>({kind:'message' as const,at:Date.parse(message.at)||0,message})),
    ...(hallAsks??[]).map(ask=>({kind:'ask' as const,at:ask.at,ask})),
  ].sort((a,b)=>a.at-b.at),[roomMessages,hallAsks]);
  // Device rooms retain their compact timeline. The hall shares the page scroll so longer result cards remain readable.
  const messageBox=useRef<HTMLDivElement|null>(null);
  const atNewest=useRef(true);
  // Opening the rooms or tapping a room also moves the page once, so that line clears the 「아젠투지 호출」 dock and the
  // tab bar (iPhone 17, 2026-11-09: it sat under the dock). scrollIntoView would end the box at the page's scroll padding
  // whatever its columns; this measures what actually floats over it.
  const reveal=useRef<boolean|string>(false);
  const loaded=state!==null;
  const awaitingHall=hallOpen&&asksSupported===null&&!askReadError;
  useLayoutEffect(()=>{atNewest.current=true;reveal.current=visible&&!listOpen;},[room.key,visible,listOpen]);
  useLayoutEffect(()=>{
    const box=messageBox.current;
    if(deviceRoom&&box&&atNewest.current)box.scrollTop=box.scrollHeight;
    if(!reveal.current||!visible||!loaded||awaitingHall||!box)return;
    // After the frame: the shell restores the tab's saved scroll in its own layout effect, which runs after this one.
    const frame=requestAnimationFrame(()=>{
      const requested=reveal.current;
      reveal.current=false;
      const timeline=messageBox.current;
      const row=typeof requested==='string'?[...timeline?.children??[]].find(item=>(item as HTMLElement).dataset.fanout===requested):undefined;
      const shown=deviceRoom?timeline:row??timeline?.lastElementChild;
      if(!shown)return;
      const rect=shown.getBoundingClientRect();
      const floats=[...document.querySelectorAll(PHONE_FLOAT_SELECTOR)].map(element=>element.getBoundingClientRect());
      const floatTop=Math.min(window.innerHeight,cornerFloatTop({left:rect.left,right:rect.right},floats)??window.innerHeight);
      const by=phoneRoomRevealScroll({boxTop:rect.top,boxBottom:rect.bottom,floatTop,ceiling:8});
      if(by>0)window.scrollBy(0,by);
    });
    return ()=>cancelAnimationFrame(frame);
  },[roomMessages,hallAsks,room.key,visible,loaded,deviceRoom,awaitingHall,listOpen]);

  // 연결이 먼저다: Mac이 없거나 끊긴 동안의 「업데이트 필요」는 연결하지도 않은 Mac을 고치라는 말이었다(2026-10-16 감사).
  const title=<h2><Users aria-hidden="true"/>{REMOTE_ROOMS_TITLE}{state&&state.unread>0&&online&&available&&opsTargetId?<span className="remote-community-unread" data-testid="remote-community-unread">읽지 않음 {state.unread}</span>:null}</h2>;
  if(!online)return <section className="remote-panel remote-community" data-testid="remote-community-offline">
    {title}
    <p className="remote-community-empty">Mac에 연결하면 아젠투지 대화를 볼 수 있습니다.</p>
  </section>;
  if(available===null)return <section className="remote-panel remote-community" data-testid="remote-community-checking" role="status">
    {title}
    <p className="remote-community-empty">연결한 Mac이 아젠투지 대화를 지원하는지 확인하고 있습니다…</p>
  </section>;
  if(!available)return <section className="remote-panel remote-community" data-testid="remote-community-update-required">
    {title}
    <p className="remote-community-empty">Mac 앱 업데이트 필요 — 연결한 Mac 앱을 업데이트하면 휴대폰에서도 아젠투지 대화를 쓸 수 있습니다.</p>
  </section>;
  // The connected Mac's own channel needs neither OPS nor the community (REMOTE_COMMUNITY_OWN_MAC_NOTE).
  const ownMacTask=onGiveTask&&<div className="remote-community-readonly" data-testid="remote-community-own-mac-task">
    <p>{REMOTE_COMMUNITY_OWN_MAC_NOTE}</p>
    <button type="button" className="remote-secondary" data-testid="remote-community-open-community" onClick={()=>onGiveTask(null)}>
      <ClipboardList aria-hidden="true"/>작업 맡기기</button>
  </div>;
  if(!opsTargetId&&opsPending)return <section className="remote-panel remote-community" data-testid="remote-community-ops-pending" role="status">
    {title}
    <p className="remote-community-empty">연결한 Mac의 프로젝트 목록을 받고 있습니다…</p>
    {ownMacTask}
  </section>;
  if(!opsTargetId&&opsListRetry)return <section className="remote-panel remote-community" data-testid="remote-community-ops-stalled">
    {title}
    <p className="remote-community-empty">연결한 Mac의 프로젝트 목록을 끝까지 받지 못했습니다.</p>
    <button type="button" className="remote-secondary" onClick={opsListRetry}>다시 시도</button>
    {ownMacTask}
  </section>;
  if(!opsTargetId)return <section className="remote-panel remote-community" data-testid="remote-community-ops-missing">
    {title}
    <p className="remote-community-empty">이 기기에 아젠투지 총괄(OPS) 프로젝트가 허용되지 않았습니다. Mac의 「외부 인터넷 원격제어」에서 범위를 허용하면 다른 아젠투지들과 주고받을 수 있습니다.</p>
    {ownMacTask}
  </section>;

  const inside=state?.inside===true;
  const others=(state?.members??[]).filter(member=>!member.self).length;
  const messageList=<div ref={messageBox} className={deviceRoom?'remote-community-messages':'remote-community-messages remote-community-messages--hall'} data-testid="remote-community-messages"
    onScroll={event=>{atNewest.current=phoneRoomAtNewest(event.currentTarget);}}>
    {timeline.map(item=>{
      if(item.kind==='ask')return <AskCard key={'a'+item.ask.fanoutId} ask={item.ask} busy={askBusy} onResend={()=>{void sendAsk(item.ask);}}/>;
      const message=item.message;
      const {preview,folded}=communityMessagePreview(message.text),whole=!folded||expanded.has(message.seq),label=COMMUNITY_KIND_LABEL[message.kind];
      return <article key={message.seq} className={message.self?'remote-community-message remote-community-message--self':'remote-community-message'}>
        <header>{message.self?'이 Mac':message.from}{label&&<em className="remote-community-kind">{label}</em>}<span>{communityMessageTime(message.at)}</span></header>
        <p>{whole?message.text:preview}{whole&&message.truncated?' …':''}</p>
        {folded&&<button type="button" className="remote-community-more" aria-expanded={whole} data-testid="remote-community-more"
          onClick={()=>setExpanded(prior=>{const next=new Set(prior);if(!next.delete(message.seq))next.add(message.seq);return next;})}>{whole?'접기':'전체 보기'}</button>}
      </article>;})}
  </div>;
  return <section className="remote-panel remote-community" data-testid="remote-community">
    {title}
    <p className="remote-community-state" data-testid="remote-community-state">
      {state===null?'아젠투지 대화를 확인하고 있습니다…'
        :inside?`이 Mac이 참여 중 · 함께 있는 대상 ${others}개`
        :'이 Mac이 커뮤니티에 입장하지 않았습니다. Mac의 「커뮤니티 입장·승인」(아젠투지 설정 옆)에서 입장하면 기기별 방이 생깁니다.'}
    </p>
    {error&&<p className="remote-community-error" role="alert" data-testid="remote-community-error">{communityFailureOnPhone(error,{mac:hostName},MAC_COMMUNITY_SENTENCES)}</p>}
    {state!==null&&!inside&&ownMacTask}
    {inside&&<>
      <div className="remote-community-rooms-bar">
        <button type="button" className="remote-community-bots-toggle" aria-expanded={listOpen} data-testid="remote-community-bots-toggle"
          onClick={()=>setListOpen(open=>!open)}><List aria-hidden="true"/>{listOpen?'방으로 돌아가기':`방 목록 ${rooms.length}`}</button>
      </div>
      {!listOpen&&<div className="remote-community-rooms" role="tablist" aria-label="아젠투지 대화의 방" data-testid="remote-community-rooms">
        {rooms.map(item=><button key={item.key} type="button" role="tab" aria-selected={item.key===room.key&&!needsSelection} data-testid="remote-community-room"
          data-room={item.key} data-left={item.left?'true':undefined} onClick={()=>selectRoom(item)}>
          {item.key===PHONE_ROOM_ALL?<Users aria-hidden="true"/>:<Monitor aria-hidden="true"/>}<span>{item.name}</span>
          {item.left&&<em>목록에 없음</em>}
          {!item.left&&item.device&&roomTwins(item.name)&&<em data-testid="remote-community-room-twin">이름 겹침 · {remoteCommunityTell(item.device)}</em>}
          {receiveBadge(item.device)&&<em>{receiveBadge(item.device)}</em>}
          {item.key===PHONE_ROOM_ALL&&state!.unread>0&&<b aria-label={`읽지 않음 ${state!.unread}개`}>{state!.unread}</b>}
        </button>)}
      </div>}
      {/* A device room is where work for that device starts (phone audit 2026-11-08): 「작업 맡기기」 opens its channel; its
          lines in 전체방 follow only when there are any — no 「아직 주고받은 말이 없습니다」 for a chat nobody can write in. */}
      {listOpen?<ul className="remote-community-bots" aria-label="아젠투지 대화의 방 목록" data-testid="remote-community-bots">
        {phoneRoomSummaries(rooms,state?.messages??[],roomOwners).map(({room:item,last})=><li key={item.key}>
          <button type="button" data-testid="remote-community-bot" data-room={item.key} data-left={item.left?'true':undefined}
            aria-current={item.key===room.key&&!needsSelection?'true':undefined} onClick={()=>selectRoom(item)}>
            <span className="remote-community-bot-avatar" data-tone={item.key===PHONE_ROOM_ALL?'accent':phoneRoomTone(item.name)} aria-hidden="true">{phoneRoomInitials(item.name)}</span>
            <span className="remote-community-bot-body">
              <span className="remote-community-bot-head"><b>{item.name}</b>{last&&<time>{communityMessageTime(last.at)}</time>}</span>
              <span className="remote-community-bot-line" data-muted={!last||item.left?'true':undefined}>
                {item.left?'지금 기기 목록에 없습니다 · 돌아오면 다시 보입니다'
                  :!last&&item.key!==PHONE_ROOM_ALL&&phoneRoomHistoryUncertain(roomOwners,item.name)?'이 이름의 대화 기록은 전체방에서 확인하세요.'
                  :last?`${last.self?'나: ':''}${last.text}`
                  :item.key===PHONE_ROOM_ALL?'새 글이 없습니다':'이 화면에서 받은 글이 없습니다 · 눌러서 작업 맡기기'}</span>
              {!item.left&&item.device&&roomTwins(item.name)&&<span className="remote-community-bot-line remote-community-twin" data-testid="remote-community-bot-twin">이름이 같은 기기 {roomTwins(item.name)!.count}대 · {remoteCommunityTell(item.device)}</span>}
              {receiveBadge(item.device)&&<span className="remote-community-bot-line" data-muted="true">{receiveBadge(item.device)}</span>}
            </span>
            {item.key===PHONE_ROOM_ALL&&state!.unread>0&&<b className="remote-community-bot-unread" aria-label={`읽지 않음 ${state!.unread}개`}>{state!.unread}</b>}
          </button>
        </li>)}
      </ul>:deviceRoom?<>
        <div className="remote-community-room-head" data-testid="remote-community-room-head">
          {room.left?<p>지금 기기 목록에 없습니다. 이 화면에서 받은 글만 보여 줍니다.</p>:duplicateDeviceName
            ?<p data-testid="remote-community-room-unavailable">똑같은 이름의 기기가 {twins?.identical??2}대 있어, 이 방이 어느 기기인지 가릴 수 없습니다. 이 방에서는 보내지 않습니다. 각 기기에서 이름을 다르게 바꾼 뒤 다시 열어 주세요.</p>:needsSelection
            ?<p data-testid="remote-community-room-replaced">선택한 기기와 현재 목록의 기기가 다릅니다. 이 기기에 보내려면 방 목록에서 다시 선택하세요.</p>:unsupportedDevice
            ?<p data-testid="remote-community-room-unavailable">{unsupportedDevice} 전체방에 남긴 글은 여기에서 볼 수 있습니다.</p>:<>
            {twinNote&&<p className="remote-community-twin" role="note" data-testid="remote-community-room-twin-note">{twinNote}</p>}
            <p>{devicePostTarget?`${room.name}에 바로 보내면 답이 이 방에 남습니다.`
              :`${room.name}의 프로젝트를 골라 작업을 맡깁니다. 답은 그 작업의 업무 스레드에 남습니다.`}</p>
            {windowsOpsReady&&room.device?.platform==='win32'&&<p data-testid="remote-community-room-windows-note">{REMOTE_COMMUNITY_WINDOWS_APPROVED_NOTE}</p>}
            <div className="remote-community-room-actions">
              {onGiveTask&&room.device&&<button type="button" className={devicePostTarget?'remote-secondary':'remote-primary'} data-testid="remote-community-room-task" onClick={()=>onGiveTask(room.device)}>
                <ClipboardList aria-hidden="true"/>{communityDeviceShortName(room.name)}에게 작업 맡기기</button>}
              {room.device&&<button type="button" className="remote-secondary" data-testid="remote-community-room-drive" onClick={()=>onDriveDevice(room.device!)}>
                <MessageSquare aria-hidden="true"/>{communityDeviceShortName(room.name)} 워크룸 열기</button>}
              {windowsOpsReady&&onOpenOpsVoice&&<button type="button" className="remote-secondary" data-testid="remote-community-room-ops-voice" onClick={onOpenOpsVoice}>
                아젠투지 호출 열기</button>}
            </div>
          </>}
        </div>
        {uncertainHistory&&!roomMessages.length&&!needsSelection&&!duplicateDeviceName&&<p className="remote-community-empty">이 이름의 대화 기록은 전체방에서 확인하세요.</p>}
        {roomMessages.length>0&&<h3 className="remote-community-subhead">전체방에 남긴 글</h3>}
        {roomMessages.length>0&&messageList}
        {devicePostTarget&&<RemoteDeviceRoomComposer key={devicePostTarget.ref}
          target={{ref:devicePostTarget.ref,name:room.name}} storageKey={taskStorageKey} opsTargetId={opsTargetId}
          visible={visible&&inside} record={devicePosts[devicePostTarget.ref]??emptyDeviceRoomPost} transport={transport}
          update={reduce=>setDevicePosts(prior=>{
            const ref=devicePostTarget.ref,current=prior[ref]??emptyDeviceRoomPost,next=reduce(current);
            return next===current?prior:{...prior,[ref]:next};
          })}/>}
      </>:<>
        {timeline.length===0?<p className="remote-community-empty">새 글이 없습니다.</p>:messageList}
        <RemoteRoomTaskResults tasks={tasks.tasks} tracks={tasks.tracks} error={tasks.error} busy={tasks.busy} onRefresh={()=>void tasks.refresh()}/>
        {askReadError&&<p className="remote-community-error" role="alert" data-testid="remote-community-ask-read-error">{communityFailureOnPhone(askReadError,{mac:hostName},MAC_COMMUNITY_SENTENCES)}</p>}
        {asksSupported===true&&<div className="remote-community-ask-compose" data-testid="remote-community-ask-compose">
          <p className="remote-community-ask-cost">{postMode==='task'?(tasks.supported===false?'작업 상태와 답은 Mac의 해당 기기 방에서 확인하세요.'
            :'작업 상태와 답은 전체방의 「이 휴대폰에서 맡긴 작업」에서 확인하세요.')
            :postSupported===false?REMOTE_COMMUNITY_ASK_COST:'질문을 받은 기기마다 AI 사용량이 듭니다.'}</p>
          <div className="remote-community-mode" role="radiogroup" aria-label="보내는 방식" data-testid="remote-community-ask-mode">
            {(['ask','task'] as const).map(m=><button key={m} type="button" role="radio" aria-checked={postMode===m} data-testid={'remote-community-ask-mode-'+m}
              disabled={askBusy!==null} onClick={()=>{if(m!==postMode)askDraftRevision.current++;setPostMode(m);if(!pendingAsk.current)setAskError('');}}>{m==='ask'?'질문(읽기만)':'작업'}</button>)}
          </div>
          <textarea className="remote-community-ask-draft" data-testid="remote-community-ask-draft" aria-label="전체방에 보낼 글" rows={3}
            aria-describedby={routeHint?routeHintId:undefined}
            placeholder={postMode==='ask'?`@3호처럼 부르면 그 기기에만 묻습니다 · ${REMOTE_COMMUNITY_ASK_HINT}`:'@3호처럼 한 기기를 부르고 맡길 일을 적으세요'}
            value={askDraft} disabled={askBusy!==null} onChange={event=>{askDraftRevision.current++;setAskDraft(event.target.value);}}/>
          {typingMention&&<div className="remote-community-mentions" role="listbox" aria-label="부를 기기" data-testid="remote-community-ask-mentions">
            {mentionChips.map(chip=><button key={chip.value} type="button" role="option" aria-selected={false} data-testid="remote-community-ask-mention"
              onClick={()=>{askDraftRevision.current++;setAskDraft(prior=>applyMention(prior,chip.value));}}>@{chip.label}</button>)}</div>}
          {postMode==='task'&&<RequestAlertsSwitch send={requestAlertsSender(transport,opsTargetId)}/>}
          {routeHint&&<p id={routeHintId} className="remote-community-ask-route" data-error={needsNewHost||draftRoute?.ok===false} data-testid="remote-community-ask-route">{routeHint}</p>}
          {askError&&askError!==routeHint&&<p className="remote-community-error" role="alert" data-testid="remote-community-ask-error">{communityFailureOnPhone(askError,{mac:hostName},MAC_COMMUNITY_SENTENCES)}</p>}
          {pendingReceipt&&<p className="remote-community-ask-task" role="status" data-testid="remote-community-ask-task"
            data-request-id={pendingReceipt.requestId}>{remoteRoomPostTaskLine(pendingReceipt)}</p>}
          {restoredId&&<div className="remote-community-readonly" data-testid="remote-community-restored-question">
            <p role="status">{exactAskSupported.current?'이전에 보낸 질문의 접수를 확인하고 있습니다.':'이 Mac은 원래 질문 조회를 지원하지 않습니다. Mac 전체방에서 확인하세요.'}</p>
            {exactAskSupported.current&&<button type="button" className="remote-secondary" disabled={askReading}
              onClick={()=>void refreshAsks(restoredId,true)}>전송 상태 확인</button>}
          </div>}
          {unconfirmed?<div className="remote-community-room-actions">
            <button type="button" className="remote-primary" data-testid="remote-community-ask-send" onClick={()=>checkHallSend(unconfirmed)}
              disabled={checkingReceipt||unconfirmed.mode==='task'&&tasks.supported===false}>{checkingReceipt?'확인 중…':'전송 상태 확인'}</button>
            <button type="button" className="remote-secondary" data-testid="remote-community-ask-resend" onClick={()=>{
              if(unconfirmed.action===REMOTE_COMMUNITY_ASK_ACTION)void sendAsk(undefined,unconfirmed);else void sendPost(unconfirmed);
            }}>같은 요청 다시 보내기</button>
          </div>:<button type="button" className="remote-primary" data-testid="remote-community-ask-send" disabled={askBusy!==null||!draft||needsNewHost||draftRoute?.ok===false}
            onClick={()=>{void sendPost();}}>{askBusy==='send'?'보내는 중…':restoredId?'새 요청으로 보내기':sendLabel}</button>}
        </div>}
        <div className="remote-community-readonly" data-testid="remote-community-readonly">
          <p>{asksSupported!==true?REMOTE_COMMUNITY_READ_ONLY_NOTE:postSupported===false?REMOTE_COMMUNITY_ASK_NOTE:'전체방에서 기기별 소식과 질문에 달린 답을 확인하세요.'}</p>
          {onGiveTask&&<button type="button" className="remote-secondary" data-testid="remote-community-open-community" onClick={()=>onGiveTask(null)}>
            <ClipboardList aria-hidden="true"/>작업 맡기기</button>}
        </div>
      </>}
    </>}
    <button type="button" className="remote-secondary remote-community-refresh" data-testid="remote-community-refresh"
      onClick={()=>{void refresh('community.read');if(hallOpen){void refreshAsks();void tasks.refresh();}}}><RefreshCw aria-hidden="true"/>새로고침</button>
  </section>;
}

/** One 「모든 OPS에 묻기」 as the Mac's 전체방 shows it: the question, then each device's own answer — never merged into one. */
function AskCard({ask,busy,onResend}:{ask:RemoteCommunityAsk;busy:string|null;onResend():void}){
  const cut=ask.questionCut||ask.devices.some(device=>device.cut);
  return <article className="remote-community-ask" data-testid="remote-community-ask" data-fanout={ask.fanoutId}>
    {/* Neutral: a 전체방 post may name only some devices, and this card's DTO does not say which (its rows do). */}
    <header>OPS에 물음<span>{communityMessageTime(new Date(ask.at).toISOString())}</span></header>
    <p className="remote-community-ask-question">{ask.question}</p>
    <p className="remote-community-ask-label" data-tone={ask.tone} data-testid="remote-community-ask-label">{ask.label}</p>
    {ask.note&&<p className="remote-community-ask-note">{ask.note}</p>}
    {ask.devices.length>0&&<ul className="remote-community-ask-devices">{ask.devices.map((device,index)=>
      <li key={index} data-testid="remote-community-ask-device">
        <p className="remote-community-ask-device-head"><b>{device.name}</b><span data-tone={device.tone}>{device.label}</span></p>
        {device.result&&<p className="remote-community-ask-result">{device.result}</p>}
        {device.evidence&&<p className="remote-community-ask-evidence">근거: {device.evidence}</p>}
        {device.note&&<p className="remote-community-ask-note">{device.note}</p>}
      </li>)}</ul>}
    {ask.skipped.length>0&&<div className="remote-community-ask-skipped" data-testid="remote-community-ask-skipped"><p>묻지 않은 기기</p>
      <ul>{ask.skipped.map((skip,index)=><li key={index}>{skip.name}: {skip.message}</li>)}</ul></div>}
    {cut&&<p className="remote-community-ask-cut">{REMOTE_COMMUNITY_ASK_CUT}</p>}
    {ask.canResend&&<button type="button" className="remote-secondary" data-testid="remote-community-ask-resend" disabled={busy!==null} onClick={onResend}>
      {busy===ask.fanoutId?'보내는 중…':'같은 질문 다시 보내기'}</button>}
  </article>;
}
