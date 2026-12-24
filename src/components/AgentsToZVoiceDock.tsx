import {useAppLanguage,AppLanguagePicker} from '../useAppLanguage';
import {t} from '../i18n';
import {voiceInputHintText} from '../voiceInputStats';
import React,{lazy,Suspense,useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react';
import {ChevronDown,ChevronUp,Layers,Maximize2,Mic,MicOff,Minimize2,Send,Settings2,Square,VolumeX,MessageSquareText,PhoneOutgoing} from 'lucide-react';
import {voiceMediaClient,VOICE_STOP_PENDING_NOTICE} from '../voiceMediaClient';
import type {VoiceTransport} from '../voiceSessionClient';
import {DockVoiceOpsReceipt} from './DockVoiceOpsReceipt';
import {workroomMentionQuery} from '../workroomProjectMention';
import {voiceMentionReferences} from '../voiceMentionReferences';
import {sendWorkroomBotMessage,useWorkroomBots,workroomBotAttempt,workroomBotCandidates,type WorkroomBotAttempt,type WorkroomBotChoice} from '../workroomBotRoute';
import {openAgentstozBotsWindow} from '../agentstozBotsWindow';
import {isEffortVoiceDraft,isExternalVoiceDraft,isPaseoLaunchVoiceDraft,VOICE_AGENT_NAMES,type VoiceActiveTarget,type VoiceProjectChoice,type VoiceProvider,type VoiceResponse} from '../voiceSessionProtocol';
import {CLOSE_OPS_VOICE_EVENT,OPEN_OPS_VOICE_EVENT} from '../VoiceSessionPanel';
import {readVoiceConsent,readTextConsent,readVoiceProvider,readVoiceRecord,voicePreferenceStorage,writeVoiceProvider,writeVoiceInteractionMode,voiceInteractionModeSnapshot,subscribeVoiceInteractionMode,type VoiceInteractionMode,type VoiceCaptionMode} from '../voicePreferences';
import {validateDeviceName} from '../deviceName';
import {AgentsToZMascot} from './AgentsToZMascot';
import {useUnsavedSessionMemory} from '../unsavedSessionMemory';
import {delegatedPhoneDraft,type PhoneDraft,type PhoneDriver} from '../delegatedPhone';
import {isTauri} from '../lib/env';
import {mainLinkRestartText} from '../mainLinkRestartNotice';
import {useMainLinkRestart} from '../useMainLinkRestart';
import {parseHandsCall,reviewedKakaoCommand} from '../liveHandsCommand';
import {personAnswer} from '../handsAnswer';
import './AgentsToZVoiceDock.css';

// Loaded on first expand: it pulls in the project-memory client, which stays out of the main bundle.
const DockSessionsPanel=lazy(()=>import('./DockSessionsPanel').then(m=>({default:m.DockSessionsPanel})));
const DockBeeperInbox=lazy(()=>import('./DockBeeperInbox').then(m=>({default:m.DockBeeperInbox})));
const DockDelegatedPhonePilot=lazy(()=>import('./DockDelegatedPhonePilot').then(m=>({default:m.DockDelegatedPhonePilot})));
const DockDelegatedPhone=lazy(()=>import('./DockDelegatedPhone').then(m=>({default:m.DockDelegatedPhone})));

/** The persistent 아젠투지 voice owner shared with the OPS panel (VoiceSessionPanel). */
export const OPS_VOICE_OWNER='voice-ops';
const VOICE_MENTION_LOOKUP_NOTICE='호출 대상 검색 중입니다. 검색이 끝난 뒤 대상을 선택하세요.';
const partnerKey=(p:VoiceActiveTarget)=>p.kind==='ops'?'ops':p.targetId+':'+p.sessionId;
/** OPS is the 총괄; a project partner carries its own device name. */
export function voicePartnerName(p:VoiceActiveTarget,deviceName?:string){
  const checked=validateDeviceName(deviceName);
  if(p.kind!=='ops')return `${p.label} · ${VOICE_AGENT_NAMES[p.agent]??p.agent}${checked.ok?` · ${checked.value}`:''}`;
  return checked.ok?`총괄(${checked.value})`:'총괄';
}
/** The status line under 「아젠투지 호출」 (VOC 2026-09-29): who is answering right now. */
export function voiceDockStatus(p:VoiceActiveTarget|undefined,deviceName?:string){return !p||p.kind==='ops'?`${voicePartnerName({kind:'ops',label:''},deviceName)} 응답중`:`${voicePartnerName(p,deviceName)} 담당자 응답중`;}

/**
 * 아젠투지 voice dock — always on screen, on every page (VOC 2026-09-29). A tap calls 아젠투지 at once
 * (the first time asks for consent in the panel); while a conversation runs it says who is answering
 * — the 총괄, or a project's AI talked to directly — and a tap on a partner switches exactly like the
 * voice command. Subtitles show each finished line with its translation.
 */
/** A phone without the OPS project talks to one of its open workrooms instead (the voice it had before the dock). */
export interface VoiceWorkroomFallback {list():Promise<{targetId:string;sessionId:string;label:string}[]>;transport(targetId:string):VoiceTransport}
interface MobileLiveDevices {
  selectedId:string;
  devices:readonly {id:string;label:string;unavailable:boolean}[];
  select(id:string):void;
  showWork?:()=>void;
  assignWork?:()=>void;
}
const noReceiptRef=():null=>null;
const noReceiptSubscriptions=()=>()=>{};
export function AgentsToZVoiceDock({transport,remote=false,deviceName,mobileLive,unavailableReason,unavailableStatus,onOpenOpsWorkroom,opsDevices,onOpenDeviceWorkroom,onAskAllOps,onOpenRooms,onOpenCeoProfile,onOpenMultiDeviceAsk,opsMissing=false,workroomFallback,notifications,localSessions=false,localBeeper=false,phonePrototype=false,phonePilot=false,phoneDemoDriver}:{transport:VoiceTransport;remote?:boolean;deviceName?:string;
  mobileLive?:MobileLiveDevices;
  localBeeper?:boolean;
  phonePrototype?:boolean;
  phonePilot?:boolean;
  /** Driver injection for the rendered simulation fixture. */
  phoneDemoDriver?:PhoneDriver;
  /** This Mac's notification stack (confirmed automatic saves), shown at the top of the dock. */
  notifications?:React.ReactNode;
  /** This Mac: offer the 「열린 AI 세션」 list (context % with save/sync). A phone has no local API for it. */
  localSessions?:boolean;
  /** This device may not reach the OPS project; with `workroomFallback` a tap talks to an open workroom's AI. */
  opsMissing?:boolean;workroomFallback?:VoiceWorkroomFallback;
  /** The short status line when voice cannot start (e.g. 「Mac 연결 끊김」); the reason is shown on a tap. */
  unavailableStatus?:string;
  /** Mac: the OPS Workroom the old header chip opened, now in the dock menu. */
  onOpenOpsWorkroom?:()=>void;
  /** 커뮤니티의 다른 아젠투지. 클릭하면 상대 OPS에서 처리할 작업을 작성하고 결과를 받는다. */
  opsDevices?:readonly {key:string;name:string}[];
  onOpenDeviceWorkroom?:(key:string)=>void;
  /** 「모든 OPS에 묻기」: one question to every other community OPS (desktop only; the phone has no such operation yet). */
  onAskAllOps?:()=>void;
  /**
   * Mac: the 「아젠투지 대화」 window (전체방 + one room per device) replaces the Settings menu's per-device and 「모든 OPS에 묻기」
   * entries. During a call, the partner picker also links directly to each device's task composer. Phone: the same name opens its 「아젠투지 대화」 pane (전체방 + one room
   * per device, each with 「작업 맡기기」) — one pane since 2026-11-08, no longer 「커뮤니티」 beside 「아젠투지 단톡방」.
   */
  onOpenRooms?:()=>void;
  onOpenCeoProfile?:()=>void;
  onOpenMultiDeviceAsk?:()=>void;
  /** Why 아젠투지 voice cannot start here (e.g. no OPS on this Mac); the dock still shows and explains. */
  unavailableReason?:string}){
  const [lang]=useAppLanguage();
  const mounted=useRef(false);
  useLayoutEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const liveTitle=mobileLive?t(lang,'liveTitle'):null;
  const selectedHostId=mobileLive?.selectedId;
  const startRoute=useRef({transport,hostId:selectedHostId});
  useLayoutEffect(()=>{startRoute.current={transport,hostId:selectedHostId};},[transport,selectedHostId]);
  const [connectionCheck,setConnectionCheck]=useState<typeof startRoute.current|null>(null);
  const state=useSyncExternalStore(voiceMediaClient.subscribe,voiceMediaClient.snapshot,voiceMediaClient.snapshot);
  // This Mac must be reopened before other devices' work reaches it (2026-12-06, F3): the same banner as the rooms window.
  const restart=useMainLinkRestart(!remote&&isTauri());
  const receiptSource=remote?transport.ownedOpsReceipt:undefined;
  const receiptRef=useSyncExternalStore(receiptSource?.subscribe??noReceiptSubscriptions,receiptSource?.snapshot??noReceiptRef,noReceiptRef);
  const originalReceipt=receiptRef&&!unavailableReason&&!opsMissing
    ?<DockVoiceOpsReceipt key={receiptRef} transport={transport} requestId={receiptRef} lang={lang}/>:null;
  const stopping=state.phase==='stopping';
  const owns=state.owner===OPS_VOICE_OWNER,active=owns&&['preparing','listening','review'].includes(state.phase);
  const interactionMode=useSyncExternalStore(subscribeVoiceInteractionMode,voiceInteractionModeSnapshot,()=> 'voice' as const);
  const textOnly=active?!!state.textOnly:interactionMode==='text';
  const composingInput=useRef(false);
  const runBusy=useRef(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[menu,setMenu]=useState(false);
  // 「열린 AI 세션」 stays open until toggled or Escape — a save in progress must not lose its result to a stray click.
  const [sessionsOpen,setSessionsOpen]=useState(false);
  // Read only: the notice stack runs the check, and no stack (the phone) means no count.
  const unsavedCount=useUnsavedSessionMemory({check:false}).unsaved.length;
  // ⋯: pick any allowed project (and optionally its AI) — the same switch as 「<프로젝트> 담당자 불러」.
  const [picker,setPicker]=useState(false),[query,setQuery]=useState(''),[choices,setChoices]=useState<VoiceProjectChoice[]|null>(null),[agent,setAgent]=useState<''|'codex'|'claude'|'hermes'|'agy'>('');
  const [projectPage,setProjectPage]=useState<{total:number;nextOffset:number|null;legacy?:boolean}|null>(null);
  const [pickerError,setPickerError]=useState(''),[loadingMore,setLoadingMore]=useState(false);
  const pickerSeq=useRef(0);
  const [provider,setProviderState]=useState<VoiceProvider>(()=>readVoiceProvider(voicePreferenceStorage())??'openai');
  const dock=useRef<HTMLElement>(null);
  const [typed,setTyped]=useState('');
  const [phoneDraft,setPhoneDraft]=useState<PhoneDraft|null>(null);
  const phoneButton=useRef<HTMLButtonElement>(null);
  const phoneEnabled=(phonePrototype||phonePilot)&&!remote;
  const openPhone=(draft:PhoneDraft)=>{
    setPhoneDraft(previous=>previous??draft);setViewMode('normal');setMenu(false);setSessionsOpen(false);setPicker(false);setFolded(false);
  };
  // # 언급 (VOC 2026-09-30): 「#이름」 names a registered project — the 총괄 gets its exact id, a workroom its folder.
  const [route,setRoute]=useState<VoiceProjectChoice|null>(null);
  const [mentions,setMentions]=useState<VoiceProjectChoice[]>([]),[mentionChoices,setMentionChoices]=useState<VoiceProjectChoice[]|null>(null);
  const [mentionSearching,setMentionSearching]=useState(false);
  const typedInput=useRef<HTMLInputElement>(null),mentionSeq=useRef(0),mentionTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const sendButton=useRef<HTMLButtonElement>(null);
  const handsEnter=useRef<{text:string;code:string;target:EventTarget}|null>(null);
  const mentionKind=workroomMentionQuery(typed,typedInput.current?.selectionStart??typed.length)?.kind;
  // `@봇이름` (PLAN stage 3): this Mac's 아젠투지봇 next to the projects. A phone has no bot API of its own.
  // One message goes to that bot as a new conversation; the voice partner does not change.
  const [botQuery,setBotQuery]=useState<string|null>(null),[botRoute,setBotRoute]=useState<WorkroomBotChoice|null>(null);
  const [botReceipt,setBotReceipt]=useState<{botId:string;name:string}|null>(null),botPending=useRef<WorkroomBotAttempt|null>(null);
  const dockBots=useWorkroomBots(active&&!remote&&botQuery!==null);
  const botChoices=active&&!remote&&botQuery!==null?workroomBotCandidates(botQuery,dockBots??[]):[];
  const clearMentionLookup=()=>{
    clearTimeout(mentionTimer.current);++mentionSeq.current;
    setMentionChoices(null);setBotQuery(null);setMentionSearching(false);
  };
  const onType=(value:string,cursor:number)=>{
    setTyped(value);clearMentionLookup();
    const q=workroomMentionQuery(value,cursor);if(!q)return;
    setBotQuery(q.kind==='route'&&!remote?q.query:null);setMentionSearching(true);
    const seq=mentionSeq.current;
    // One search per pause, not per key: a phone's reads share a per-minute budget.
    const settle=(list:VoiceProjectChoice[]|null)=>{
      if(seq!==mentionSeq.current)return;
      setMentionChoices(list?.length?list:null);setMentionSearching(false);
    };
    mentionTimer.current=setTimeout(()=>void voiceMediaClient.searchProjects(q.query).then(settle,()=>settle(null)),200);
  };
  const chooseMention=(p:VoiceProjectChoice)=>{
    const input=typedInput.current,cursor=input?.selectionStart??typed.length,q=workroomMentionQuery(typed,cursor);if(!q)return;
    // @ 호출 becomes the chip (who gets this one message); # 언급 stays in the words as 「#이름」.
    const insert=q.kind==='route'?'':'#'+p.label+' ',at=q.start+insert.length;
    const next=typed.slice(0,q.start)+insert+typed.slice(cursor);
    setTyped(next);clearMentionLookup();
    if(q.kind==='route'){setRoute(p);setBotRoute(null);}else setMentions(list=>list.some(m=>m.id===p.id)?list:[...list,p].slice(-8));
    // Only if nothing was typed since: moving the caret under fast typing scrambled the words (「줘빌드해」).
    requestAnimationFrame(()=>{if(!input||input.value!==next)return;input.focus();input.setSelectionRange(at,at);});
  };
  const chooseBot=(bot:WorkroomBotChoice)=>{
    const input=typedInput.current,cursor=input?.selectionStart??typed.length,q=workroomMentionQuery(typed,cursor);if(!q||q.kind!=='route'||!bot.usable)return;
    const next=typed.slice(0,q.start)+typed.slice(cursor);
    setTyped(next);clearMentionLookup();
    setRoute(null);setBotRoute(bot);setBotReceipt(null);setError('');
    requestAnimationFrame(()=>{if(!input||input.value!==next)return;input.focus();input.setSelectionRange(q.start,q.start);});
  };
  const [rooms,setRooms]=useState<{targetId:string;sessionId:string;label:string}[]|null>(null);
  // Folded to one row so it does not cover a workroom's keys (VOC 2026-09-30); remembered on this device.
  const [folded,setFoldedState]=useState(()=>{try{return localStorage.getItem('agentstoz-voice-dock-folded')==='1';}catch{return false;}});
  const setFolded=(next:boolean)=>{setFoldedState(next);try{localStorage.setItem('agentstoz-voice-dock-folded',next?'1':'0');}catch{/* per-device convenience only */}};
  const [viewMode,setViewMode]=useState<'normal'|'compact'|'captions'>('normal');
  const captionList=useRef<HTMLOListElement>(null);
  const showView=(next:'normal'|'compact'|'captions')=>{
    composingInput.current=false;setViewMode(next);setMenu(false);setPicker(false);setRooms(null);
    if(next!=='normal')window.dispatchEvent(new Event(CLOSE_OPS_VOICE_EVENT));
  };

  // The OPS panel sits above the dock instead of covering it.
  // Layout px (offsetHeight), not getBoundingClientRect: in a browser build #root is scaled by the 화면 배율
  // (src/uiZoom.ts, 125% by default) and everything that reads this offset is laid out inside #root. A scaled
  // height lifted the panel 25% too far and pushed its 닫기 above the window (click sweep 2026-11-01, 1440×900).
  useLayoutEffect(()=>{
    const node=dock.current;if(!node||typeof ResizeObserver==='undefined')return;
    const root=document.documentElement,apply=()=>root.style.setProperty('--voice-dock-offset',viewMode==='captions'?'0px':Math.ceil(node.offsetHeight+12)+'px');
    apply();const observer=new ResizeObserver(apply);observer.observe(node);
    return()=>{observer.disconnect();root.style.removeProperty('--voice-dock-offset');};
  },[viewMode]);
  useEffect(()=>{if(!active){setMenu(false);setPicker(false);setRoute(null);setMentions([]);clearMentionLookup();setBotRoute(null);setBotReceipt(null);}},[active]);
  useEffect(()=>()=>{clearTimeout(mentionTimer.current);++mentionSeq.current;},[]);
  useEffect(()=>{if(!active)setViewMode('normal');},[active]);
  useEffect(()=>{if(viewMode==='captions'&&captionList.current)captionList.current.scrollTop=captionList.current.scrollHeight;},[viewMode,state.captions.length]);
  // Pop-ups close like pop-ups (VOC 2026-09-30): outside click, Escape, or a new partner (voice or tap).
  useEffect(()=>{
    if(!menu&&!picker&&!rooms)return;
    const outside=(event:PointerEvent)=>{if(dock.current&&!dock.current.contains(event.target as Node)){setMenu(false);setPicker(false);setRooms(null);}};
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){setMenu(false);setPicker(false);setRooms(null);}};
    document.addEventListener('pointerdown',outside,true);document.addEventListener('keydown',escape);
    return()=>{document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',escape);};
  },[menu,picker,rooms]);
  useEffect(()=>{
    if(!sessionsOpen)return;
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')setSessionsOpen(false);};
    document.addEventListener('keydown',escape);return()=>document.removeEventListener('keydown',escape);
  },[sessionsOpen]);
  // One panel above the dock at a time: the OPS panel sits on top of the dock's height, and an expanded session list
  // under it left the panel only its head on screen. The save runner outlives the list. The settings menu folds too —
  // 「대화 방식 → 음성」 opens the consent panel from inside the menu, which (z 1000) then covered the panel's checkbox.
  useEffect(()=>{
    const fold=()=>{setSessionsOpen(false);setMenu(false);setPicker(false);setRooms(null);};
    window.addEventListener(OPEN_OPS_VOICE_EVENT,fold);return()=>window.removeEventListener(OPEN_OPS_VOICE_EVENT,fold);
  },[]);
  const partnerNow=owns&&state.session?.activeTarget?JSON.stringify(state.session.activeTarget):'';
  useEffect(()=>{setPicker(false);},[partnerNow]);
  useEffect(()=>{
    const sequence=++pickerSeq.current;
    if(!picker||!active)return;
    setChoices(null);setProjectPage(null);setPickerError('');setLoadingMore(false);
    const timer=setTimeout(()=>{voiceMediaClient.searchProjectsPage(query).then(found=>{if(sequence!==pickerSeq.current)return;
      // An older Mac cannot list projects: open the voice panel instead, where voice can still name one.
      if(found===null){setPicker(false);openPanel();return;}
      setChoices(found.projects);setProjectPage(found);
    }).catch(e=>{if(sequence===pickerSeq.current)setPickerError(e instanceof Error?e.message:'프로젝트 목록을 불러오지 못했습니다.');});},query?250:0);
    return()=>{clearTimeout(timer);};
  },[picker,query,active]);
  const loadMore=async()=>{
    const offset=projectPage?.nextOffset;if(offset===null||offset===undefined||loadingMore)return;
    const sequence=pickerSeq.current;setLoadingMore(true);setPickerError('');
    try{
      const page=await voiceMediaClient.searchProjectsPage(query,offset);
      if(sequence!==pickerSeq.current)return;
      if(!page||page.legacy||page.nextOffset!==null&&page.nextOffset<=offset)throw Error('프로젝트 목록이 바뀌었습니다. 검색을 다시 해 주세요.');
      setChoices(previous=>[...(previous??[]),...page.projects.filter(choice=>!previous?.some(existing=>existing.id===choice.id))]);
      setProjectPage(page);
    }catch(e){if(sequence===pickerSeq.current)setPickerError(e instanceof Error?e.message:'프로젝트 목록을 더 불러오지 못했습니다.');}
    finally{if(sequence===pickerSeq.current)setLoadingMore(false);}
  };
  // A phone that switches to another Mac remounts the dock; the old Mac's conversation ends with it.
  useEffect(()=>()=>{if(remote&&voiceMediaClient.snapshot().owner===OPS_VOICE_OWNER)void voiceMediaClient.stop();},[remote]);
  const openPanel=()=>window.dispatchEvent(new Event(OPEN_OPS_VOICE_EVENT));
  // A phone never granted the OPS project gets told what to change instead of a generic scope error.
  const explain=(message:string)=>remote&&/프로젝트 범위를 허용/.test(message)?'이 기기에는 아젠투지(OPS) 프로젝트가 허용되지 않았습니다. Mac의 외부 인터넷 QR 원격제어에서 이 기기의 프로젝트 범위에 OPS를 추가하세요.':message;
  const run=async(action:()=>Promise<unknown>)=>{if(runBusy.current)return;runBusy.current=true;setBusy(true);setError('');try{await action();}catch(e){setError(explain(e instanceof Error?e.message:'음성 요청을 확인하세요.'));}finally{runBusy.current=false;setBusy(false);}};
  // The draft card has its own in-flight flag (VOC 2026-10-01: 보내기·버리기 looked live but did nothing while a typed
  // message or a partner switch was still on its way over the phone relay). It edits in place: the panel's editor sits
  // behind a tall dock on a phone, so 「고쳐서 보내기」 opening it looked like a dead button.
  const [draftBusy,setDraftBusy]=useState(false),[editText,setEditText]=useState<string|null>(null);
  const draftId=state.session?.draft?.id??null;
  useEffect(()=>{setEditText(null);},[draftId]);
  const runDraft=async(action:()=>Promise<unknown>)=>{if(draftBusy)return;setDraftBusy(true);setError('');try{await action();setEditText(null);}catch(e){setError(explain(e instanceof Error?e.message:'음성 요청을 확인하세요.'));}finally{setDraftBusy(false);}};
  /** Same consent/configured rules as 아젠투지 voice, on one workroom's own voice (phone without OPS). */
  const startWorkroom=async(room:{targetId:string;sessionId:string},onlyText=textOnly)=>{
    const via=workroomFallback!.transport(room.targetId),chosen=readVoiceProvider(voicePreferenceStorage())??'openai';
    if(!(onlyText?readTextConsent(voicePreferenceStorage(),chosen):readVoiceConsent(voicePreferenceStorage(),chosen))){openPanel();return false;}
    const caps=await via({action:'capabilities',requestId:crypto.randomUUID()});
    if(!(caps.providers?.[chosen]?.configured??(chosen==='openai'&&!!caps.configured)))throw Error(`Mac의 ${chosen==='gemini'?'Gemini':'OpenAI'} 음성 설정에서 API 키를 연결하세요.`);
    if(!mounted.current)return false;
    setRooms(null);
    await voiceMediaClient.start(OPS_VOICE_OWNER,{kind:'workroom',targetId:room.targetId,sessionId:room.sessionId},'conversation',via,!!caps.historySupported&&readVoiceRecord(voicePreferenceStorage()),chosen,onlyText);
    return true;
  };
  const startFallback=async(onlyText=textOnly)=>{
    const open=await workroomFallback!.list();
    if(!mounted.current)return false;
    if(!open.length)throw Error('이 기기에는 아젠투지(OPS)가 허용되지 않았습니다. 원격 작업에서 워크룸을 연 뒤 누르면 그 워크룸 AI와 음성으로 대화합니다.');
    if(open.length===1)return startWorkroom(open[0]!,onlyText);
    setRooms(open);return false;
  };
  const start=async(onlyText=textOnly)=>{
    if(unavailableReason)throw Error(unavailableReason);
    if(opsMissing&&workroomFallback)return startFallback(onlyText);
    const chosen=readVoiceProvider(voicePreferenceStorage())??'openai';
    // Consent is asked once, in the panel, and remembered on this device.
    if(!(onlyText?readTextConsent(voicePreferenceStorage(),chosen):readVoiceConsent(voicePreferenceStorage(),chosen))){openPanel();return false;}
    const requested=startRoute.current;
    const stillSelected=()=>mounted.current&&startRoute.current===requested;
    setConnectionCheck(requested);
    let caps;
    try{caps=await requested.transport({action:'capabilities',requestId:crypto.randomUUID()});}
    catch(error){if(!stillSelected())return false;throw error;}
    finally{if(mounted.current)setConnectionCheck(current=>current===requested?null:current);}
    if(!stillSelected())return false;
    if(!(onlyText?readTextConsent(voicePreferenceStorage(),chosen):readVoiceConsent(voicePreferenceStorage(),chosen))){openPanel();return false;}
    const configured=caps.providers?.[chosen]?.configured??(chosen==='openai'&&!!caps.configured);
    if(!configured){openPanel();return false;}
    await voiceMediaClient.start(OPS_VOICE_OWNER,{kind:'ops'},'conversation',requested.transport,!!caps.historySupported&&readVoiceRecord(voicePreferenceStorage()),chosen,onlyText);
    return true;
  };
  const call=()=>run(async()=>{
    setFolded(false);if(active){openPanel();return;}
    if(mobileLive)writeVoiceInteractionMode(voicePreferenceStorage(),'voice');
    await start(mobileLive?false:textOnly);
  });
  const changeMode=(next:VoiceInteractionMode)=>run(async()=>{
    if(active){
      if(next==='voice'&&!readVoiceConsent(voicePreferenceStorage(),state.session?.provider??provider)){writeVoiceInteractionMode(voicePreferenceStorage(),next);openPanel();return;}
      await voiceMediaClient.setTextOnly(next==='text');
      if(next==='voice'&&voiceMediaClient.snapshot().textOnly)return;
    }
    writeVoiceInteractionMode(voicePreferenceStorage(),next);setFolded(false);
  });
  const current=owns?state.session?.activeTarget:undefined;
  const listed=active&&state.partners?state.partners:[];
  // The one answering is always in the row, even before the list catches up with a voice switch.
  const partners=current?.kind==='workroom'&&listed.length&&!listed.some(p=>partnerKey(p)===partnerKey(current))?[listed[0]!,current,...listed.slice(1)]:listed;
  const deviceChoices=!remote&&onOpenDeviceWorkroom?opsDevices??[]:[];
  const partnerPickerLabel=deviceChoices.length?'이 기기 프로젝트 담당자 또는 다른 기기 OPS 고르기':'이 기기의 다른 프로젝트 담당자 고르기';
  const draftPending=!!(owns&&state.session?.draft);
  // The hint promises what the host does: only when this Mac relays (never guessed from the partner alone).
  const relay=active&&state.relaySupported===true&&current?.kind==='workroom'?current:null;
  const handsOffer=useRef<{name:string;until:number}|null>(null);
  const localReady=!remote&&!active&&!stopping&&!unavailableReason;
  const textReferences=voiceMentionReferences(typed,mentions);
  // Keyboard admission and submission must pick the same route, including after a Workroom call ends.
  // 「혹시 Codex 앱인가요?」 → 「응」 opens exactly the app that was named.
  const offeredHands=(text:string)=>!active&&handsOffer.current&&handsOffer.current.until>Date.now()&&personAnswer(text)==='yes'?handsOffer.current.name+' 열어':text;
  const handsCommand=!remote&&!route&&!botRoute&&(!active||(!textReferences.length&&current?.kind!=='workroom'))
    ? parseHandsCall(offeredHands(typed)):null;
  const localCommand=localReady?handsCommand:null;
  const runHandsOnKeyRelease=handsCommand&&handsCommand.kind!=='stop'&&handsCommand.kind!=='invalid'&&
    !(handsCommand.kind==='kakao-message'&&handsCommand.review);
  const actionLabel=localCommand?.kind==='kakao-message'
    ?localCommand.review?'핸즈 · 카카오톡 초안':localCommand.message?'핸즈 · 카카오톡 전송':'핸즈 · 본문 확인 필요'
    :localCommand?.kind==='open-app'?'핸즈 · 앱 열기'
    :localCommand?.kind==='close-windows'?'핸즈 · 창 닫기'
    :localCommand?.kind==='fill'?localCommand.launch?'핸즈 · 앱 열고 빈칸에 입력':'핸즈 · 빈칸에 입력'
    :localCommand?.kind==='select'?localCommand.launch?'핸즈 · 앱 열고 선택':'핸즈 · 항목 선택'
    :localCommand?.kind==='press'?localCommand.launch?'핸즈 · 앱 열고 버튼 누르기':'핸즈 · 버튼 누르기'
    :localCommand?.kind==='calculate'?localCommand.launch?'핸즈 · 계산기 열고 계산':'핸즈 · 계산기로 계산'
    :localCommand?.kind==='stop'?'핸즈 · 중단'
    :localCommand?.kind==='invalid'?'핸즈 · 명령 확인 필요':null;
  const endLabel=textOnly?'텍스트 대화 종료':remote?'음성 종료':'음성 끄기';
  const status=unavailableReason?unavailableStatus??'OPS 연결 필요':localReady?actionLabel??'대기 중 · AI 연결 꺼짐':textOnly?(active?'텍스트로만 · '+voicePartnerName(current??{kind:'ops',label:''},deviceName):'텍스트로 대화하기'):!owns||state.phase==='idle'||state.phase==='ended'||state.phase==='failed'?(unavailableReason?unavailableStatus??'OPS 연결 필요':opsMissing&&workroomFallback?'눌러서 말하기 · 워크룸':'눌러서 말하기')
    :state.phase==='preparing'?'연결 중…':voiceDockStatus(current,deviceName)+(state.microphone?'':' · 마이크 꺼짐');
  const checkingSelectedHost=connectionCheck?.transport===transport&&connectionCheck.hostId===selectedHostId;
  const connectionStartStatus=checkingSelectedHost?[deviceName?.trim(),t(lang,'loadingSettings')+'…'].filter(Boolean).join(' · ')
    :owns&&state.phase==='preparing'?[deviceName?.trim(),'연결 중…'].filter(Boolean).join(' · '):null;
  // Subtitles step aside while a list is open, so nothing stacks up to the top of the screen.
  const lines=active&&(state.textOnly||state.captionMode!=='off')&&!picker&&!menu?state.captions.slice(folded?-1:-2):[];
  // Every voice error shows here (the panel is usually closed): a mic that will not resume, a muted reply, a failure.
  const shownError=error||(owns?explain(state.error):'');
  // Why it ended, or what was sent somewhere other than the current partner's box.
  const [handsNotice,setHandsNotice]=useState('');
  const [handsPending,setHandsPending]=useState(false);
  // Stop can be retried, but its first click permanently dismisses a pending review.
  type HandsAttempt={stopRequested:boolean;stop?:Promise<void>};
  const handsAttempt=useRef<HandsAttempt|null>(null);
  const [handsStopping,setHandsStopping]=useState(false);
  useEffect(()=>{if(active)setHandsNotice('');},[active]);
  const sendHands=(text:string)=>transport({action:'hands',text,requestId:'hands_'+Date.now()+'_'+crypto.randomUUID()});
  const stopLocalHands=()=>{
    const attempt=handsAttempt.current;
    if(!attempt||attempt.stop)return;
    attempt.stopRequested=true;
    setHandsStopping(true);
    attempt.stop=sendHands('핸즈 멈춰').then(reply=>{
      if(handsAttempt.current===attempt)setHandsNotice(reply.handsNotice??'핸즈 · 중단 상태를 확인하세요.');
    }).catch(()=>{
      if(handsAttempt.current===attempt){
        setHandsNotice('핸즈 · 중단 여부를 확인하지 못했습니다. 화면을 확인하세요.');
        attempt.stop=undefined;setHandsStopping(false);
      }
    });
  };
  useEffect(()=>{
    if(!handsPending||remote||active)return;
    const stop=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||event.defaultPrevented||event.isComposing||event.repeat)return;
      event.preventDefault();void stopLocalHands();
    };
    window.addEventListener('keydown',stop);
    return ()=>window.removeEventListener('keydown',stop);
  },[handsPending,remote,active]);
  const notice=owns&&state.session&&!shownError?state.session.notice:'';
  // Why a conversation ended is said once, for a few seconds — left up, it covered the page under the dock
  // (2026-10-02 iPhone 17: the Mac status line and 새로고침 sat behind 「음성 대화를 종료했습니다」 for an hour).
  const endedSessionId=state.phase==='ended'?state.session?.id??null:null;
  const [endedShown,setEndedShown]=useState<string|null>(null);
  useEffect(()=>{if(!endedSessionId)return;setEndedShown(endedSessionId);const t=setTimeout(()=>setEndedShown(current=>current===endedSessionId?null:current),8000);return()=>clearTimeout(t);},[endedSessionId]);
  const showNotice=!!notice&&(state.phase==='ended'&&endedShown===endedSessionId||active&&/핸즈 · |에 보냄|전달하지 못함|입력하지 않았|입력하는 중|종료되어 총괄로|원격 작업 시작|원격 시작 미확인|OPS 요청 ID/.test(notice));
  const setProvider=(next:VoiceProvider)=>{setProviderState(next);writeVoiceProvider(voicePreferenceStorage(),next);};
  const firstMention=mentionChoices?.[0]?{kind:'project' as const,project:mentionChoices[0]}:botChoices.find(bot=>bot.usable)?{kind:'bot' as const,bot:botChoices.find(bot=>bot.usable)!}:null;
  const awaitingRoute=mentionKind==='route'&&(mentionSearching||(!firstMention&&active&&!remote&&botQuery!==null&&dockBots===null));
  useEffect(()=>{if(!awaitingRoute)setError(current=>current===VOICE_MENTION_LOOKUP_NOTICE?'':current);},[awaitingRoute]);
  const mentionPicker=active&&(mentionChoices||botChoices.length)?<div className="az-voice-dock__mentions" role="listbox" aria-label={mentionKind==='route'?(botChoices.length?'호출할 프로젝트나 봇 선택':'호출할 프로젝트 선택'):'언급할 프로젝트 선택'} data-testid="voice-dock-mentions">
      {(mentionChoices??[]).map((p,index)=><button type="button" role="option" aria-selected={index===0} key={p.id} onMouseDown={e=>e.preventDefault()} onClick={()=>chooseMention(p)}>{mentionKind==='route'?'@':'#'} {p.label}{validateDeviceName(deviceName).ok?` · ${deviceName!.trim()}`:''}</button>)}
      {botChoices.map(bot=><button type="button" role="option" aria-selected={firstMention?.kind==='bot'&&firstMention.bot.botId===bot.botId} key={'bot:'+bot.botId} data-testid="voice-dock-bot-option" disabled={!bot.usable} title={bot.usable?'이 글을 이 Mac의 아젠투지봇에게 새 대화로 보냅니다':bot.reason} onMouseDown={e=>e.preventDefault()} onClick={()=>chooseBot(bot)}>@ {bot.name} · {bot.usable?'아젠투지봇':'지금 열 수 없음'}</button>)}
    </div>:null;
  const errorLine=shownError?<p className="az-voice-dock__error" role="alert" data-testid="voice-dock-error">{shownError}</p>:null;
  const botReceiptLine=botReceipt&&!shownError?<p className="az-voice-dock__notice" role="status" data-testid="voice-dock-bot-receipt">‘{botReceipt.name}’에게 새 대화로 보냈습니다. 답은 「아젠투지 대화」에서 봅니다. <button type="button" className="az-voice-dock__link" data-testid="voice-dock-bot-open" onClick={()=>void openAgentstozBotsWindow(botReceipt.botId).catch(e=>setError('대화 창을 열지 못했습니다. '+(e instanceof Error?e.message:String(e))))}>대화 창 열기</button></p>:null;
  // A local, short-lived editor, separate from both the conversation and any
  // Workroom draft. Only a structured pre-compose response may open it.
  const kakaoScope=remote||route||botRoute||draftPending||stopping||unavailableReason||current?.kind==='workroom'
    ?null:active?state.session?.id??null:localReady?'standby':null;
  const [kakao,setKakao]=useState<{scope:string;recipient:string;message:string;focus:'recipient'|'message';expires:number}|null>(null);
  const expires=kakao?.expires;
  useEffect(()=>{
    if(!expires)return;
    if(kakao?.scope!==kakaoScope){setKakao(null);return;}
    const timer=setTimeout(()=>setKakao(null),Math.max(0,expires-Date.now()));
    return ()=>clearTimeout(timer);
  },[expires,kakaoScope,kakao?.scope]);
  // The call's AI prepared a KakaoTalk message (hands_kakao_message): the same check opens with it, once per message.
  // Nothing is sent until the person presses 「카카오톡 전송」, which runs the same validated command as typing it.
  const kakaoReview=active&&kakaoScope===state.session?.id?state.session?.kakaoReview:undefined;
  const kakaoReviewSeen=useRef<string|null>(null);
  useEffect(()=>{
    if(!kakaoReview||!kakaoScope||kakaoReviewSeen.current===kakaoReview.id)return;
    kakaoReviewSeen.current=kakaoReview.id;
    if(!reviewedKakaoCommand(kakaoReview.recipient,kakaoReview.message))return;
    setKakao({scope:kakaoScope,recipient:kakaoReview.recipient,message:kakaoReview.message,focus:'message',expires:Date.now()+120_000});
  },[kakaoReview?.id,kakaoScope]);
  const acceptHandsReply=(text:string,reply:VoiceResponse)=>{
    if(!kakaoScope||!reply.handsKakao||!reply.handsNotice)return;
    const command=parseHandsCall(text);
    if(command?.kind!=='kakao-message')return;
    const recipient=command.recipient??'',message=command.message??'';
    const focus=reply.handsKakao==='message'&&recipient?'message':'recipient';
    setKakao({scope:kakaoScope,recipient,message,focus,expires:Date.now()+120_000});
  };
  const sendStandby=async(text:string,command=text)=>{
    const attempt:HandsAttempt={stopRequested:false};
    handsAttempt.current=attempt;
    setHandsStopping(false);setHandsPending(true);
    setTyped(current=>current===text?'':current);
    try{
      handsOffer.current=null;
      const reply=await sendHands(command);
      if(reply.handsOffer&&!attempt.stopRequested)handsOffer.current={name:reply.handsOffer,until:Date.now()+60_000};
      // A stop acknowledgement says nothing about an action that may already have run.
      if(attempt.stopRequested&&reply.handsKakao){
        setHandsNotice('핸즈 · 카카오톡 초안을 취소했습니다. 메시지를 보내지 않았습니다.');
      }else{
        setHandsNotice(reply.handsNotice??'핸즈 · 입력 상태를 확인하세요.');
        if(!attempt.stopRequested)acceptHandsReply(command,reply);
      }
    }catch(error){
      if(!attempt.stopRequested)throw error;
      setHandsNotice('핸즈 · 실행 결과를 확인하지 못했습니다. 다시 시도하기 전에 앱을 확인하세요.');
    }finally{
      // Retire first so a late stop cannot replace the result. Drain before reusing 'local-dock'.
      handsAttempt.current=null;
      await attempt.stop;
      setHandsPending(false);setHandsStopping(false);
    }
  };
  const edit=kakao&&kakao.scope===kakaoScope?kakao:null;
  const reviewed=edit?reviewedKakaoCommand(edit.recipient,edit.message):undefined;
  const dismissKakao=()=>{setKakao(null);setHandsNotice('');};
  const confirmKakao=()=>{
    if(!edit||!reviewed||busy||runBusy.current||Date.now()>=edit.expires)return;
    dismissKakao();
    // No automatic retry or continuation after an uncertain send. This explicit
    // click starts one new validated command on the same local surface.
    void run(async()=>{
      if(!active)return sendStandby(reviewed);
      const live=voiceMediaClient.snapshot();
      if(live.session?.id!==edit.scope||live.session.activeTarget?.kind==='workroom'||live.session.draft)return;
      await voiceMediaClient.sendText(reviewed,[],undefined,reply=>acceptHandsReply(reviewed,reply),true);
    });
  };
  const textComposer=edit?<section className="az-voice-dock__draft az-voice-dock__kakao" data-testid="hands-kakao" aria-label="카카오톡 메시지 확인"
    onKeyDown={event=>{
      if(event.nativeEvent.isComposing||event.keyCode===229)return;
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();dismissKakao();}
      if(event.key==='Enter'&&event.target instanceof HTMLInputElement){
        event.preventDefault();
        if(event.target.name==='recipient')event.currentTarget.querySelector<HTMLInputElement>('input[name="message"]')?.focus();
      }
    }}>
    <b>카카오톡 · 보내기 전 확인</b>
    <label>받는 사람<input name="recipient" autoComplete="off" autoFocus={edit.focus==='recipient'}
      onFocus={e=>e.currentTarget.select()} value={edit.recipient} placeholder="채팅방의 정확한 이름"
      onChange={e=>setKakao({...edit,recipient:e.target.value})}/></label>
    <label>내용<input name="message" autoComplete="off" autoFocus={edit.focus==='message'}
      value={edit.message} placeholder="보낼 메시지" onChange={e=>setKakao({...edit,message:e.target.value})}/></label>
    {!reviewed&&edit.recipient&&edit.message&&<p role="status">이름과 본문을 확인해 주세요. 짧은 한 줄만 보낼 수 있습니다.</p>}
    <div><button type="button" onClick={dismissKakao}>취소</button>
      <button type="button" className="az-voice-dock__send" disabled={busy||!reviewed} onClick={confirmKakao}>카카오톡 전송</button>
    </div>
  </section>:<form className="az-voice-dock__type" data-testid="voice-dock-type"
    onBlur={()=>{handsEnter.current=null;}}
    onKeyDown={e=>{
      if(e.key==='Escape')handsEnter.current=null;
      if(e.key!=='Enter'||e.defaultPrevented||!runHandsOnKeyRelease||e.nativeEvent.isComposing||composingInput.current||e.keyCode===229)return;
      if(e.target!==typedInput.current&&e.target!==sendButton.current)return;
      // Hands measures physical input. Finish the submit keystroke before starting that observation.
      e.preventDefault();
      if(!e.repeat&&!sendButton.current?.disabled)handsEnter.current??={text:typed,code:e.code,target:e.target};
    }}
    onKeyUp={e=>{
      if(e.key!=='Enter'||handsEnter.current?.code!==e.code)return;
      const submit=handsEnter.current;
      handsEnter.current=null;
      e.preventDefault();
      if(submit.text===typed&&submit.target===e.target&&runHandsOnKeyRelease&&!firstMention&&!awaitingRoute&&
         !e.nativeEvent.isComposing&&!composingInput.current&&e.keyCode!==229&&!sendButton.current?.disabled){
        e.currentTarget.requestSubmit();
      }
    }}
    onSubmit={e=>{e.preventDefault();handsEnter.current=null;const text=typed;if(stopping||composingInput.current||!text.trim())return;
        if(awaitingRoute){setError(VOICE_MENTION_LOOKUP_NOTICE);return;}
        // Settings hide the conversation. Return to it when the person sends from the visible composer.
        setMenu(false);
        if(phoneEnabled&&!botRoute&&!route&&(!relay||/^(?:아젠투지|AgentsToZ)[,\s:]+/i.test(text.trim()))){
          const draft=delegatedPhoneDraft(text);
          if(draft){if(!phoneDraft){openPhone(draft);onType('',0);setMentions([]);setError('');}else setError('열려 있는 대신 전화 카드를 먼저 마무리하세요.');return;}
        }
        // An unanswered send keeps its request ID: the same words to the same bot ask the host about that request again.
        if(botRoute){const bot=botRoute;void run(async()=>{const attempt=workroomBotAttempt(botPending.current,bot.botId,text.trim());botPending.current=attempt;setBotReceipt(null);await sendWorkroomBotMessage(attempt);botPending.current=null;setTyped(current=>current===text?'':current);setMentions([]);setMentionChoices(null);setBotRoute(null);setBotReceipt({botId:bot.botId,name:bot.name});});return;}
        setHandsNotice('');
        if(!active&&handsCommand){
          void run(()=>sendStandby(text,offeredHands(text)));
          return;
        }
        setBotReceipt(null);void run(async()=>{if(!active){writeVoiceInteractionMode(voicePreferenceStorage(),'text');if(!await start(true))return;}await voiceMediaClient.sendText(text,textReferences,route?.id,reply=>acceptHandsReply(text,reply),!!handsCommand);setTyped(current=>current===text?'':current);setMentions([]);setMentionChoices(null);setRoute(null);});}}>
      {/* This box talks to the 아젠투지 voice AI, not the workroom's CLI (VOC 2026-09-30: 「…· Codex에게」 read as typing into Codex). */}
      {/* While talking to a project AI the words go into its workroom as-is (relay); otherwise to 아젠투지. */}
      {route&&<button type="button" className="az-voice-dock__route" data-testid="voice-dock-route" title="이 한 번의 입력만 그 프로젝트 워크룸에 넣습니다. 대화 상대는 바뀌지 않습니다. 눌러서 취소" onClick={()=>setRoute(null)}>@ {route.label}{validateDeviceName(deviceName).ok?` · ${deviceName!.trim()}`:''} ×</button>}
      {botRoute&&<button type="button" className="az-voice-dock__route" data-testid="voice-dock-bot-route" title="이 한 번의 입력만 이 Mac의 아젠투지봇에게 새 대화로 보냅니다. 대화 상대는 바뀌지 않습니다. 눌러서 취소" onClick={()=>setBotRoute(null)}>@ {botRoute.name} · 아젠투지봇 ×</button>}
      <input aria-label={botRoute?`${botRoute.name}에게 보낼 내용`:route?`${route.label} 워크룸에 맡길 내용`:relay?`${voicePartnerName(relay,deviceName)} 워크룸에 입력`:t(lang,'inputAgent')} placeholder={botRoute?`${botRoute.name}에게 새 대화로 · 대화 상대는 그대로`:route?`${route.label}에 맡길 내용 · 대화 상대는 그대로`:(relay?`${voicePartnerName(relay,deviceName)}에 그대로 입력 · @@아젠투지 로 총괄에게`:t(lang,'inputAgent'))+(state.partnersSupported?' · @ 호출 · # 언급':'')} aria-description={relay?`말하거나 입력하면 ${voicePartnerName(relay,deviceName)} 워크룸에 「현재 세션에 전송」처럼 그대로 들어가고, 결과를 아젠투지가 읽어 줍니다. 아젠투지에게 말하려면 「아젠투지, …」로 시작하세요.`:textOnly?'총괄 아젠투지와 글로 대화합니다. 마이크와 음성 재생은 사용하지 않습니다.':'총괄 아젠투지에게 글로 말합니다. 답은 음성으로 옵니다.'} ref={typedInput} onCompositionStart={()=>{handsEnter.current=null;composingInput.current=true;}} onCompositionEnd={()=>{composingInput.current=false;}} value={typed} maxLength={1300} disabled={busy||owns&&state.phase==='preparing'} onChange={e=>onType(e.target.value,e.target.selectionStart??e.target.value.length)}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing||composingInput.current||e.keyCode===229)return;
          if(e.key==='Enter'&&e.repeat){e.preventDefault();return;}
          if(e.key==='Escape'&&(mentionSearching||mentionChoices||botQuery!==null)){e.preventDefault();e.stopPropagation();clearMentionLookup();}
          else if((e.key==='Enter'||e.key==='Tab')&&firstMention){e.preventDefault();if(firstMention.kind==='project')chooseMention(firstMention.project);else chooseBot(firstMention.bot);}
          else if(e.key==='Enter'&&awaitingRoute){e.preventDefault();setError(VOICE_MENTION_LOOKUP_NOTICE);}
        }}/>
      {/* WebKit renders title in a separate protected macOS window. Keep keyboard
          hints in the accessibility tree so our own submit doesn't block Control. */}
      <button ref={sendButton} type="submit" aria-label={t(lang,'sendText')} aria-keyshortcuts="Enter" aria-description={actionLabel??undefined} disabled={busy||stopping||owns&&state.phase==='preparing'||!typed.trim()}><Send size={14}/></button>
    </form>;
  const stagedEffort=active&&state.session?.draft&&isEffortVoiceDraft(state.session.draft.id)?state.session.draft:null;
  const effortConfirmation=stagedEffort&&<div className="az-voice-dock__draft" data-testid="voice-dock-effort" role="group" aria-label="에포트 변경 확인">
    <p><b>{stagedEffort.label}</b>{stagedEffort.text}</p>
    <div><button type="button" className="az-voice-dock__send" disabled={draftBusy} onClick={()=>void runDraft(()=>voiceMediaClient.submit(stagedEffort.text,true))}>에포트 적용</button>
      <button type="button" disabled={draftBusy} onClick={()=>void runDraft(()=>voiceMediaClient.discard())}>취소</button></div>
  </div>;
  if(active&&viewMode==='compact'&&!phoneDraft)return <aside ref={dock} className="az-voice-dock az-voice-dock--compact" data-testid="voice-dock" data-active="true" data-remote={remote?'true':'false'} aria-label="아젠투지 음성 · 대화 중">
    <button type="button" className="az-voice-dock__compact-button" data-testid="voice-dock-restore" aria-label="음성 창 펼치기 · 대화 계속 중" title="대화는 계속됩니다 · 음성 창 펼치기" onClick={()=>showView('normal')}><AgentsToZMascot size={28}/><span className="az-voice-dock__live-dot"/><span className="az-voice-dock__sr-only">{draftPending?'보낼 지시 초안 대기 중':status}</span></button>
  </aside>;
  if(active&&viewMode==='captions'&&!phoneDraft)return <aside ref={dock} className="az-voice-dock az-voice-dock--fullscreen" data-testid="voice-dock" data-active="true" data-remote={remote?'true':'false'} aria-label={state.textOnly?'아젠투지 텍스트 대화 전체 화면':'아젠투지 자막 전체 화면'}>
    <section className="az-voice-dock__fullscreen-panel" role="dialog" aria-modal="true" aria-label={state.textOnly?'아젠투지 텍스트 대화 전체 화면':'아젠투지 자막 전체 화면'} data-testid="voice-dock-fullscreen">
      <header className="az-voice-dock__fullscreen-header"><div><strong>{state.textOnly?'아젠투지 대화':'아젠투지 자막'}</strong><small>{status}</small></div><div className="az-voice-dock__fullscreen-actions">
        <button type="button" data-testid="voice-dock-fullscreen-minimize" onClick={()=>showView('compact')}>창 내리기</button>
        <button type="button" data-testid="voice-dock-fullscreen-close" onClick={()=>showView('normal')}>작게 보기</button>
      </div></header>
      <ol ref={captionList} className="az-voice-dock__fullscreen-captions" data-testid="voice-dock-fullscreen-captions" aria-live="polite">
        {state.captionMode==='off'&&!state.textOnly?<li className="az-voice-dock__fullscreen-empty">자막이 꺼져 있습니다. 아래에서 자막을 켜세요.</li>:state.captions.length?state.captions.map(line=><li key={line.id} data-role={line.role}><b>{line.role==='user'?'나':'아젠투지'}</b><span>{line.text}</span>{state.captionMode==='bilingual'&&<small data-state={line.state}>{line.translation??(line.state==='translating'?'통역 중…':'')}</small>}</li>):<li className="az-voice-dock__fullscreen-empty">{state.textOnly?'입력한 글과 답변이 여기에 표시됩니다.':'말씀하시면 자막이 여기에 표시됩니다.'}</li>}
      </ol>
      {effortConfirmation}{!state.textOnly&&stagedEffort&&errorLine}
      <footer className="az-voice-dock__fullscreen-footer"><label>자막 <select aria-label="전체 화면 자막" value={state.captionMode} onChange={e=>voiceMediaClient.setCaptionMode(e.target.value as VoiceCaptionMode)}><option value="bilingual">원문 + 통역</option><option value="original">{t(lang,'originalOnly')}</option><option value="off">{t(lang,'off')}</option></select></label>
        {!state.textOnly&&<button type="button" onClick={()=>state.microphone?voiceMediaClient.finishInput():void run(()=>voiceMediaClient.resumeInput())} disabled={!state.microphone&&state.phase!=='review'}>{state.microphone?'마이크 끄기':'마이크 켜기'}</button>}
        <button type="button" onClick={()=>void voiceMediaClient.stop()}>{endLabel}</button></footer>
      {originalReceipt}
      {state.textOnly&&<div className="az-voice-dock__fullscreen-compose">{errorLine}{botReceiptLine}{mentionPicker}{textComposer}</div>}
    </section>
  </aside>;
  return <aside ref={dock} className="az-voice-dock" data-testid="voice-dock" data-active={active?'true':'false'} data-remote={remote?'true':'false'} aria-label={liveTitle??(textOnly?'아젠투지 텍스트 대화':'아젠투지 음성')}>
    {notifications}
    {mobileLive&&!active&&(mobileLive.devices.length>1||mobileLive.showWork)&&<div className="az-voice-dock__live-bar">
      {mobileLive.devices.length>1&&<label className="az-voice-dock__live-device">
        <span>{t(lang,'liveDevice')}</span>
        <span className="az-voice-dock__live-select">
          <select aria-label={t(lang,'liveDevice')} data-testid="voice-dock-live-device" value={mobileLive.selectedId} disabled={busy||!!typed.trim()}
            onChange={event=>{if(!runBusy.current&&!typed.trim())mobileLive.select(event.currentTarget.value);}}>
            {mobileLive.devices.map(device=><option key={device.id} value={device.id} disabled={device.unavailable&&device.id!==mobileLive.selectedId}>{device.label}</option>)}
          </select>
          <ChevronDown size={14} aria-hidden="true"/>
        </span>
      </label>}
      {mobileLive.showWork&&<button type="button" className="az-voice-dock__text-start" data-testid="voice-dock-live-work" onClick={()=>{setMenu(false);mobileLive.showWork?.();}}>{t(lang,'liveWork')}</button>}
    </div>}
    {localBeeper&&!remote&&<Suspense fallback={null}><DockBeeperInbox onOpenRooms={onOpenRooms}/></Suspense>}
    {lines.length>0&&<ol className="az-voice-dock__captions" data-testid="voice-dock-captions" aria-live="polite">
      {lines.map(line=><li key={line.id} data-role={line.role}>
        <span className="az-voice-dock__said"><b>{line.role==='user'?'나':'아젠투지'}</b>{line.text}</span>
        {state.captionMode==='bilingual'&&<span className="az-voice-dock__translation" data-state={line.state}>{line.translation??(line.state==='translating'?'통역 중…':'')}</span>}
      </li>)}
    </ol>}
    {/* Things that come and go sit above the character so it stays put; the partners sit under it. */}
    {rooms&&!active&&<div className="az-voice-dock__picker" data-testid="voice-dock-rooms">
      <p className="az-voice-dock__hint">이 기기에는 아젠투지(OPS)가 허용되지 않아, 열린 워크룸의 AI와 음성으로 대화합니다. 어느 워크룸과 말할까요?</p>
      <ul>{rooms.map(room=><li key={room.sessionId}><button type="button" data-testid="voice-dock-room" disabled={busy||stopping} onClick={()=>void run(()=>startWorkroom(room))}>{room.label}</button></li>)}</ul>
      <button type="button" className="az-voice-dock__text-button" onClick={()=>setRooms(null)}>닫기</button>
    </div>}
    {picker&&active&&<div className="az-voice-dock__picker" data-testid="voice-dock-picker">
      {onOpenDeviceWorkroom&&deviceChoices.length>0&&<>
        <p className="az-voice-dock__hint">{t(lang,'otherDevices',{count:deviceChoices.length})}</p>
        <ul aria-label="다른 기기 OPS">{deviceChoices.map(device=><li key={device.key}>
          <button type="button" data-testid={'voice-dock-open-device-workroom-'+device.key} onClick={()=>{setPicker(false);onOpenDeviceWorkroom(device.key);}}>{device.name} · 작업 맡기기</button>
        </li>)}</ul>
      </>}
      <input type="search" aria-label="이 기기 프로젝트 검색" placeholder="이 기기 프로젝트 이름·별명·초성 검색" value={query} autoFocus onChange={e=>{++pickerSeq.current;setChoices(null);setProjectPage(null);setQuery(e.target.value);}} maxLength={300}/>
      <label>담당 AI<select aria-label="담당 AI" data-testid="voice-dock-picker-agent" value={agent} onChange={e=>setAgent(e.target.value as typeof agent)}>
        <option value="">실행 중인 AI · 없으면 Codex</option><option value="claude">Claude</option><option value="codex">Codex</option><option value="hermes">Hermes</option><option value="agy">Antigravity</option></select></label>
      {draftPending&&<p className="az-voice-dock__hint" data-testid="voice-dock-picker-locked">초안을 보내거나 버린 뒤 대화 상대를 바꿀 수 있습니다.</p>}
      {pickerError&&<p className="az-voice-dock__error" role="alert">{pickerError}</p>}
      {choices===null?(!pickerError&&<p className="az-voice-dock__hint" role="status">불러오는 중…</p>):choices.length===0?<p className="az-voice-dock__hint">찾는 프로젝트가 없습니다.</p>:<>
        <p className="az-voice-dock__hint" role="status" data-testid="voice-dock-picker-count">{projectPage?.legacy?`현재 ${choices.length}개 표시 · 다른 프로젝트는 검색하세요`:`선택 가능한 ${projectPage?.total??choices.length}개 중 ${choices.length}개 표시`}{choices.length>6?' · 목록 스크롤':''}</p>
        <ul aria-label="검색된 프로젝트">{choices.map(choice=><li key={choice.id}><button type="button" data-testid="voice-dock-pick" disabled={busy||draftPending} title={draftPending?'초안을 보내거나 버린 뒤 대화 상대를 바꿀 수 있습니다':undefined}
          onClick={()=>void run(async()=>{await voiceMediaClient.switchPartner({kind:'project',targetId:choice.id,...(agent?{agent}:{})});setPicker(false);})}>{choice.label}{validateDeviceName(deviceName).ok?` · ${deviceName!.trim()}`:''}</button></li>)}</ul>
        {projectPage?.nextOffset!==null&&projectPage?.nextOffset!==undefined&&<button type="button" className="az-voice-dock__text-button" data-testid="voice-dock-picker-more" disabled={loadingMore} onClick={()=>void loadMore()}>{loadingMore?'더 불러오는 중…':'더 보기'}</button>}
      </>}
    </div>}
    {menu&&<div className="az-voice-dock__menu" data-testid="voice-dock-menu">
      {onOpenRooms&&<button type="button" data-testid="voice-dock-open-rooms" title={remote?'전체방과 기기별 방을 봅니다. 기기 방의 「작업 맡기기」로 그 기기의 프로젝트에 작업을 맡깁니다.':'전체방과 기기별 방을 한 창에서 봅니다. 다른 기기에 맡긴 작업과 답이 그 기기의 방에 남습니다.'}
        onClick={()=>{setMenu(false);onOpenRooms();}}>{t(lang,'roomsMenu')}{(opsDevices??[]).length?` · ${t(lang,'otherDevices',{count:(opsDevices??[]).length})}`:''}</button>}
      {/* 아젠투지봇 대화 창 from the dock (owner 2026-12-11: the bots were only under 아젠투지 설정's folded section). This Mac's
          bots only — not on the phone's remote dock. With no bot chosen the window lists them, or points to making a first one. */}
      {!remote&&<button type="button" data-testid="voice-dock-open-bots" title="이 Mac의 아젠투지봇과 대화 창에서 이야기합니다. 봇이 없으면 만들 곳을 안내합니다."
        onClick={()=>{setMenu(false);void openAgentstozBotsWindow().catch(e=>setError('대화 창을 열지 못했습니다. '+(e instanceof Error?e.message:String(e))));}}>{t(lang,'botsMenu')}</button>}
      <AppLanguagePicker/>
      <label>{t(lang,'conversationMode')}<select aria-label={t(lang,'conversationMode')} value={textOnly?'text':'voice'} disabled={busy||state.phase==='preparing'} onChange={e=>void changeMode(e.target.value as VoiceInteractionMode)}><option value="voice">{t(lang,'voiceAndText')}</option><option value="text">{t(lang,'textOnly')}</option></select></label>
      {textOnly&&<p className="az-voice-dock__hint">마이크를 켜거나 답변 소리를 재생하지 않습니다. 선택한 AI의 연결 설정을 사용합니다.</p>}
      {/* Always changeable (VOC 2026-09-30: a locked picker read as broken). A running conversation keeps its provider. */}
      <label>{t(lang,'voiceProvider')}<select aria-label={t(lang,'voiceProvider')} data-testid="voice-dock-provider" value={provider} onChange={e=>setProvider(e.target.value as VoiceProvider)}><option value="openai">OpenAI Realtime</option><option value="gemini">Gemini Live</option></select></label>
      {active&&state.session&&state.session.provider!==provider&&<p className="az-voice-dock__hint" data-testid="voice-dock-provider-next">지금 대화는 {state.session.provider==='openai'?'OpenAI':'Gemini'}로 계속되고, 다음 대화부터 {provider==='openai'?'OpenAI':'Gemini'}를 씁니다.</p>}
      <label>{t(lang,'captions')}<select aria-label={t(lang,'captions')} data-testid="voice-dock-caption-mode" value={state.captionMode} onChange={e=>voiceMediaClient.setCaptionMode(e.target.value as VoiceCaptionMode)}>
        <option value="bilingual">{t(lang,'bilingual')}</option><option value="original">{t(lang,'originalOnly')}</option><option value="off">{t(lang,'off')}</option></select></label>
      <button type="button" onClick={()=>{setMenu(false);openPanel();}}>{t(lang,remote||active?'openVoicePanel':'voiceSettings')}</button>
      {receiptSource&&!receiptRef&&!unavailableReason&&!opsMissing&&<DockVoiceOpsReceipt transport={transport} lang={lang}/>}
      {active&&mobileLive?.showWork&&<button type="button" data-testid="voice-dock-live-work" onClick={()=>{setMenu(false);setFolded(true);mobileLive.showWork?.();}}>{t(lang,'liveWork')}</button>}
      {mobileLive?.assignWork&&<button type="button" data-testid="voice-dock-live-assign" onClick={()=>{setMenu(false);setFolded(true);mobileLive.assignWork?.();}}>{t(lang,'liveAssign')}</button>}
      {onOpenOpsWorkroom&&<button type="button" data-testid="voice-dock-open-ops-workroom" onClick={()=>{setMenu(false);onOpenOpsWorkroom();}}>{opsDevices?.length?t(lang,'openDeviceWorkroom',{name:deviceName?.trim()||t(lang,'thisDevice')}):t(lang,'openOps')}</button>}
      {onOpenCeoProfile&&<button type="button" data-testid="voice-dock-open-ceo-profile" onClick={()=>{setMenu(false);onOpenCeoProfile();}}>{t(lang,'leadProfile')}</button>}
      {onOpenMultiDeviceAsk&&<button type="button" data-testid="voice-dock-menu-multi-device" onClick={()=>{setMenu(false);onOpenMultiDeviceAsk();}}>{t(lang,'askManyMacs')}</button>}
      {!onOpenRooms&&onAskAllOps&&(opsDevices??[]).length>0&&<button type="button" data-testid="voice-dock-ask-all-ops"
        title="다른 기기 OPS마다 같은 질문을 보내고, 각 기기가 자기 장기기억과 git으로 확인한 답을 기기별로 받습니다."
        onClick={()=>{setMenu(false);onAskAllOps();}}>모든 OPS에 묻기</button>}
      {!onOpenRooms&&onOpenDeviceWorkroom&&(opsDevices??[]).map(device=><button key={device.key} type="button"
        data-testid={'voice-dock-open-device-workroom-'+device.key}
        title={`${device.name}에서 OPS를 열어 처리할 작업을 작성하고 결과를 받습니다.`}
        onClick={()=>{setMenu(false);onOpenDeviceWorkroom(device.key);}}>OPS 열고 작업 맡기기 · {device.name}</button>)}
    </div>}
    {localSessions&&sessionsOpen&&<Suspense fallback={<p className="az-voice-dock__notice" role="status">세션 목록을 불러오는 중…</p>}><DockSessionsPanel/></Suspense>}
    {/* A draft 아젠투지 made waits for the person; the dock must say so, or it looks like nothing happened. */}
    {effortConfirmation}
    {active&&state.session?.draft&&!stagedEffort&&<div className="az-voice-dock__draft" data-testid="voice-dock-draft" role="group" aria-label="보낼 지시 초안">
      {editText===null
        ?<p><b>📝 {state.session.draft.label}에 보낼 초안</b>{state.session.draft.text}</p>
        :<label><b>📝 {state.session.draft.label}에 보낼 초안 고치기</b><textarea data-testid="voice-dock-draft-edit" aria-label="보낼 지시 고치기" value={editText} rows={4} maxLength={4000} disabled={draftBusy} onChange={e=>setEditText(e.target.value)}/></label>}
      <p className="az-voice-dock__hint">{draftBusy?'보내는 중… Mac의 답을 기다립니다.':isPaseoLaunchVoiceDraft(state.session.draft.id)?'원격 작업공간과 실행 설정을 확인한 뒤 Paseo에서 시작하세요.':isExternalVoiceDraft(state.session.draft.id)?'내용과 받을 대화를 확인한 뒤 아래 버튼을 누르세요.':editText===null?'「보내」라고 말하거나 아래 버튼을 누르세요. 보내거나 버린 뒤 대화 상대를 바꿀 수 있습니다. 워크룸이 질문을 기다리면 Mac이 보내지 않고 알려 줍니다.':'고친 내용을 보내면 이 글이 그대로 워크룸에 입력됩니다.'}</p>
      <div><button type="button" className="az-voice-dock__send" data-testid="voice-dock-draft-send" disabled={draftBusy||editText!==null&&!editText.trim()} onClick={()=>{const text=editText??state.session!.draft!.text;void runDraft(()=>voiceMediaClient.submit(text,true));}}>{draftBusy?'초안 보내는 중…':isPaseoLaunchVoiceDraft(state.session.draft.id)?'Paseo에서 시작':editText===null?'초안 보내기':'고친 내용 보내기'}</button>
        <button type="button" data-testid="voice-dock-draft-discard" disabled={draftBusy} onClick={()=>void runDraft(()=>voiceMediaClient.discard())}>버리기</button>
        <button type="button" data-testid="voice-dock-draft-edit-toggle" disabled={draftBusy} onClick={()=>setEditText(editText===null?state.session!.draft!.text:null)}>{editText===null?'고쳐서 보내기':'고치기 취소'}</button></div>
    </div>}
    {originalReceipt}
    {!remote&&handsPending&&<p className="az-voice-dock__notice">
      <span role="status" data-testid="hands-pending">핸즈 실행 중</span>{' '}
      <button type="button" className="az-voice-dock__link" data-testid="hands-stop"
        aria-keyshortcuts="Escape" disabled={handsStopping} onClick={()=>void stopLocalHands()}>{handsStopping?'중단 확인 중':'핸즈 중단 · Esc'}</button>
    </p>}
    {!active&&!remote&&handsNotice&&<p className="az-voice-dock__notice" role="status" data-testid="hands-notice">{handsNotice}</p>}
    {showNotice&&<p className="az-voice-dock__notice" role="status" data-testid="voice-dock-notice">{notice.replace('AgentsToZ OPS','아젠투지')}</p>}
    {stopping&&<p className="az-voice-dock__notice" role="status" data-testid="voice-dock-stopping">{VOICE_STOP_PENDING_NOTICE}</p>}
    {owns&&active&&state.connectionNotice&&<p className="az-voice-dock__notice" role="status" aria-live="polite" data-testid="voice-dock-connection-recovery">{state.connectionNotice}</p>}
    {restart&&<p className="az-voice-dock__error" role="alert" data-testid="voice-dock-restart-needed">{mainLinkRestartText(restart)}</p>}
    {errorLine}
    {botReceiptLine}
    {owns&&active&&!shownError&&state.inputHint&&<p className="az-voice-dock__notice" role="status" data-testid="voice-dock-input-hint" data-hint={state.inputHint}>{voiceInputHintText(state.inputHint,state.device)}</p>}
    <div className="az-voice-dock__main">
      <button type="button" className="az-voice-dock__call" data-testid="voice-dock-call" disabled={busy||stopping} onClick={()=>void call()}
        aria-label={active?`아젠투지 · ${status} · 대화 창 열기`:mobileLive?t(lang,'liveSpeak'):textOnly?'아젠투지 호출 · 텍스트 시작':'아젠투지 호출 · 음성 시작'}
        title={active?'대화 창 열기':mobileLive?t(lang,'liveSpeak'):textOnly?'텍스트 대화 시작':'음성 켜기'}>
        <AgentsToZMascot size={34}/>
        <span><strong>{liveTitle??t(lang,'callAgent')}</strong><small data-testid="voice-dock-status" aria-live="polite" data-plain={!connectionStartStatus&&!active&&!mobileLive&&status==='눌러서 말하기'?'true':undefined}>
          {connectionStartStatus??(mobileLive&&!active&&!unavailableReason?[deviceName?.trim(),t(lang,'liveSpeak')].filter(Boolean).join(' · '):status)}
        </small></span>
      </button>
      {/* With text saved as the conversation mode, 「아젠투지 호출」 already starts a text conversation (its label says so):
          a second 「텍스트로만」 beside it did the same thing (phone audit 2026-11-08). It stays while voice is the mode. */}
      {!active&&(mobileLive||!textOnly)&&<button type="button" className="az-voice-dock__text-start" data-testid="voice-dock-text-start" aria-label={mobileLive?t(lang,'liveChat'):'텍스트로만 시작'} disabled={busy||stopping} onClick={()=>{writeVoiceInteractionMode(voicePreferenceStorage(),'text');setFolded(false);void run(()=>start(true));}}><MessageSquareText size={17}/><span>{t(lang,mobileLive?'liveChat':'textOnly')}</span></button>}
      {localReady&&textOnly&&<button type="button" className="az-voice-dock__text-start" data-testid="voice-dock-voice-start" disabled={busy}
        onClick={()=>{setFolded(false);void run(()=>start(false));}}><Mic size={16} aria-hidden="true"/>음성 켜기</button>}
      {active&&<div className="az-voice-dock__controls">
        {!state.textOnly&&(state.microphone
          ?<button type="button" data-testid="voice-dock-mic" aria-label="마이크 끄기" title="마이크 끄기" onClick={()=>voiceMediaClient.finishInput()}><Mic size={15}/></button>
          :<button type="button" data-testid="voice-dock-mic" aria-label="마이크 켜기" title="마이크 켜기" disabled={state.phase!=='review'} onClick={()=>void run(()=>voiceMediaClient.resumeInput())}><MicOff size={15}/></button>)}
        {state.muted&&!state.textOnly&&<button type="button" data-testid="voice-dock-speaker" aria-label="답변 소리 켜기" title="답변 소리 켜기" onClick={()=>voiceMediaClient.toggleSpeaker()}><VolumeX size={15}/></button>}
        <button type="button" data-testid="voice-dock-stop" aria-label={endLabel} onClick={()=>void voiceMediaClient.stop()}><Square size={13}/></button>
        <button type="button" data-testid="voice-dock-fold" aria-label={folded?'대화 상대·입력칸 펼치기':'한 줄로 접기'} aria-expanded={!folded} title={folded?'대화 상대·입력칸 펼치기':'한 줄로 접기 · 화면을 덜 가립니다'} onClick={()=>{if(folded)void voiceMediaClient.refreshPartners().catch(()=>{});setFolded(!folded);setPicker(false);}}>{folded?<ChevronUp size={15}/>:<ChevronDown size={15}/>}</button>
        <button type="button" data-testid="voice-dock-fullscreen-open" aria-label="자막 전체 화면" title="자막 전체 화면" disabled={!!phoneDraft} onClick={()=>showView('captions')}><Maximize2 size={15}/></button>
        <button type="button" data-testid="voice-dock-minimize" aria-label="작은 아이콘으로 내리기" title="대화를 유지하며 작은 아이콘으로 내리기" disabled={!!phoneDraft} onClick={()=>showView('compact')}><Minimize2 size={15}/></button>
      </div>}
      {localSessions&&<button type="button" className="az-voice-dock__settings az-voice-dock__sessions-toggle" data-testid="voice-dock-sessions" aria-label={`${sessionsOpen?'열린 AI 세션 접기':'열린 AI 세션 펼치기 · 컨텍스트와 기억 저장'}${unsavedCount?` · 저장 안 된 프로젝트 ${unsavedCount}개`:''}`} aria-expanded={sessionsOpen} title={unsavedCount?`저장 안 된 프로젝트 ${unsavedCount}개 · 펼쳐서 지금 저장·모두 저장`:'열린 프로젝트·AI 세션의 컨텍스트 %와 지금 저장·동기화'} onClick={()=>{if(!sessionsOpen)window.dispatchEvent(new Event(CLOSE_OPS_VOICE_EVENT));setSessionsOpen(v=>!v);setMenu(false);setPicker(false);}}><Layers size={15}/>{unsavedCount>0&&<span className="az-voice-dock__badge" data-testid="voice-dock-sessions-unsaved" aria-hidden="true">{unsavedCount>9?'9+':unsavedCount}</span>}</button>}
      <button type="button" className="az-voice-dock__settings" data-testid="voice-dock-settings" aria-label="음성 설정" aria-expanded={menu} title="음성 제공자·자막 설정" onClick={()=>{setProviderState(readVoiceProvider(voicePreferenceStorage())??'openai');setMenu(v=>!v);setPicker(false);setSessionsOpen(false);}}><Settings2 size={15}/></button>
    </div>
    {active&&!folded&&state.partnersSupported!==false&&partners.length>0&&<div className="az-voice-dock__partners" role="group" aria-label="대화 상대" data-testid="voice-dock-partners">
      {partners.map(p=>{const selected=!!current&&partnerKey(current)===partnerKey(p)||!current&&p.kind==='ops';
        return <button type="button" key={partnerKey(p)} aria-pressed={selected} data-testid={p.kind==='ops'?'voice-dock-partner-ops':'voice-dock-partner'} disabled={busy||selected||draftPending} title={draftPending&&!selected?'초안을 보내거나 버린 뒤 대화 상대를 바꿀 수 있습니다':undefined}
          onClick={()=>void run(()=>voiceMediaClient.switchPartner(p.kind==='ops'?{kind:'ops'}:{kind:'workroom',targetId:p.targetId,sessionId:p.sessionId}))}>{selected?'✓ ':''}{voicePartnerName(p,deviceName)}</button>;})}
      {onOpenMultiDeviceAsk&&<button type="button" data-testid="voice-dock-multi-device" onClick={()=>{setPicker(false);onOpenMultiDeviceAsk();}}>여러 Mac에 묻기</button>}
      <button type="button" data-testid="voice-dock-partner-more" aria-expanded={picker} aria-label={partnerPickerLabel} title={`${partnerPickerLabel} · 이 기기 담당자는 「<이름> 담당자 불러」라고 말해도 됩니다`} onClick={()=>{setQuery('');setChoices(null);setPicker(v=>!v);setMenu(false);setSessionsOpen(false);}}>⋯</button>
    </div>}
    {relay&&!folded&&<p className="az-voice-dock__hint az-voice-dock__relay" data-testid="voice-dock-relay">말하거나 입력하면 {voicePartnerName(relay,deviceName)} 워크룸에 그대로 들어갑니다 · 아젠투지에게는 「아젠투지, …」</p>}
    {!folded&&mentionPicker}
    {!folded&&textComposer}
    {phoneEnabled&&!phoneDraft&&<button ref={phoneButton} className="az-voice-dock__phone-action" type="button" onClick={()=>openPhone({name:'',number:'',purpose:''})}><PhoneOutgoing size={15} aria-hidden="true"/>대신 전화</button>}
    {phoneEnabled&&phoneDraft&&<Suspense fallback={<p role="status">대신 전화 준비 중…</p>}>
      {phonePilot?<DockDelegatedPhonePilot initial={phoneDraft}
        voiceBusy={!state.textOnly&&['preparing','listening','review'].includes(state.phase)}
        close={()=>{setPhoneDraft(null);requestAnimationFrame(()=>phoneButton.current?.focus());}}/>:
      <DockDelegatedPhone initial={phoneDraft} driver={phoneDemoDriver} voiceBusy={!state.textOnly&&['preparing','listening','review'].includes(state.phase)}
        close={()=>{setPhoneDraft(null);requestAnimationFrame(()=>phoneButton.current?.focus());}}/>}
    </Suspense>}
  </aside>;
}
