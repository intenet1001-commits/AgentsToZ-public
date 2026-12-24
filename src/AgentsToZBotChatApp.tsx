import React,{useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Bot,BookMarked,CalendarClock,MessageSquarePlus,Plus,Send,Settings,SquareTerminal} from 'lucide-react';
import type {AgentsToZBotListView} from './agentstozBotHost';
import type {BotConversationPage,BotConversationSummary} from './agentstozBotConversations';
import {BotCreateForm,botStatusLine,type BotScopeProject} from './AgentsToZBotsPanel';
import {BOT_KEY_NONE,listenAgentstozBotSwitch,requestAgentstozBotsAction} from './agentstozBotsWindow';
import {isTauri} from './lib/env';
import {AgentsToZBotRoutinesPanel} from './AgentsToZBotRoutinesPanel';
import {BOT_CHAT_SEND_RECEIPT_PREFIX,botChatSendReceipts,forgetBotChatSend,rememberBotChatSend,sentConversationId,type BotChatSendReceipt} from './botChatSendReceipts';
import './AgentsToZBotChatApp.css';

/**
 * 아젠투지봇 대화 창 (docs/plans/agentstoz-bot-2026-11-07/PLAN.md §11.2). Left: the bots and each bot's conversations.
 * Right: chat bubbles over the bot's own session. Everything shown comes from the host — replies from the session's exact
 * end-of-turn record, approval screens as questions to answer in the terminal. A send that failed keeps its request ID,
 * so trying again can never make the bot do the same thing twice.
 */
type Pending={requestId:string;text:string};
type ChatRoute={botId:string|null;conversationId:string|null};
type ChatDraft={text:string;pending:Pending|null};
const EMPTY_DRAFT:ChatDraft={text:'',pending:null};
const routeKey=({botId,conversationId}:ChatRoute)=>`${botId??''}:${conversationId??''}`;
type MemoryNote={text:string;revision:number;updatedAt:string|null};
const MEMORY_BYTES=8000;
const utf8Length=(text:string)=>new TextEncoder().encode(text).length;
const BOTS_MS=15_000,ACTIVE_MS=2_000,IDLE_MS=10_000;
const ACTIVE_STATES=new Set(['starting','running','needs-answer']);
const STATE_TEXT:Record<string,string>={starting:'봇을 여는 중',running:'봇이 일하는 중',['needs-answer']:'터미널에서 답을 기다림',completed:'답함',failed:'보내지 못함',unknown:'확인 필요',closed:'닫힘'};
const newRequestId=()=>'msg_'+crypto.randomUUID().replaceAll('-','');
const readable=(error:unknown,fallback:string)=>{const message=error instanceof Error?error.message:'';return /[가-힣]/.test(message)?message:fallback;};
class BotRequestError extends Error {
  constructor(message:string,readonly status:number){super(message);}
}

export async function botRequest(body?:unknown,signal?:AbortSignal):Promise<any>{
  const response=await fetch(`${isTauri()?'http://127.0.0.1:3001':''}/api/control-profile/bots`,{method:body===undefined?'GET':'POST',
    headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:signal??AbortSignal.timeout(20_000)});
  const result=await response.json().catch(()=>null);
  if(!response.ok||result?.success!==true)throw new BotRequestError(result?.error??'아젠투지봇의 응답을 확인하지 못했습니다.',response.status);
  return result;
}

type RoomsBotLayout={
  active:boolean;
  creating:boolean;
  openRevision:number;
  botId:string|null;
  onOpen:(botId:string)=>void;
  onCreate:()=>void;
  /**
   * 「확인 필요」 (src/agentstozNeedsMe.ts): open this bot's exact conversation, or its routines, once per revision.
   * Opening only — nothing is sent, answered or changed.
   */
  focus?:{conversationId:string|null;routines:boolean;revision:number}|null;
  render:(list:React.ReactNode,chat:React.ReactNode)=>React.ReactElement;
};
const requestBotSettings=(_path:string,body?:unknown,signal?:AbortSignal)=>botRequest(body,signal);

export function AgentsToZBotChatApp({initialBot,rooms}:{initialBot:string;rooms?:RoomsBotLayout}){
  const embedded=!!rooms, requestedBot=rooms?.botId;
  const active=rooms?.active??true, openRevision=rooms?.openRevision??0;
  const [visible,setVisible]=useState(()=>document.visibilityState!=='hidden');
  useEffect(()=>{
    const update=()=>setVisible(document.visibilityState!=='hidden');
    document.addEventListener('visibilitychange',update);
    return()=>document.removeEventListener('visibilitychange',update);
  },[]);
  const [bots,setBots]=useState<AgentsToZBotListView[]|null>(null),[listProblem,setListProblem]=useState('');
  const [projects,setProjects]=useState<BotScopeProject[]>([]);
  const [listedBot,setListedBot]=useState<string|null>(null),[historyProblem,setHistoryProblem]=useState('');
  const [route,setRoute]=useState<ChatRoute>({botId:initialBot===BOT_KEY_NONE?null:initialBot,conversationId:null});
  const location=useRef(route);
  const {botId,conversationId}=route;
  const [conversations,setConversations]=useState<BotConversationSummary[]>([]);
  const [page,setPage]=useState<BotConversationPage|null>(null);
  const [drafts,setDrafts]=useState<Record<string,ChatDraft>>({});
  const currentKey=routeKey(route);
  const {text:draft,pending}=drafts[currentKey]??EMPTY_DRAFT;
  const updateDraft=useCallback((key:string,update:(prior:ChatDraft)=>ChatDraft)=>{
    setDrafts(previous=>{
      const next=update(previous[key]??EMPTY_DRAFT);
      const drafts={...previous};
      if(next.text||next.pending)drafts[key]=next;else delete drafts[key];
      return drafts;
    });
  },[]);
  const [busy,setBusy]=useState(false),[problem,setProblem]=useState('');
  const [sendReceipts,setSendReceipts]=useState<BotChatSendReceipt[]>([]);
  const [dismissibleReceipt,setDismissibleReceipt]=useState('');
  useEffect(()=>{
    const refresh=()=>{
      try{setSendReceipts(botChatSendReceipts(localStorage));}
      catch(e){setProblem(readable(e,'보관한 봇 전송 기록을 읽지 못했습니다.'));}
    };
    const onStorage=(event:StorageEvent)=>{if(event.key===null||event.key.startsWith(BOT_CHAT_SEND_RECEIPT_PREFIX))refresh();};
    refresh();
    window.addEventListener('storage',onStorage);
    return()=>window.removeEventListener('storage',onStorage);
  },[]);
  const botReceipts=sendReceipts.filter(receipt=>receipt.botId===botId);
  const receiptToCheck=botReceipts.find(receipt=>receipt.conversationId===conversationId||sentConversationId(receipt)===conversationId)??botReceipts[0];
  const sending=useRef(false),listRequest=useRef(0),botsRequest=useRef(0);
  // 봇 기억 (src/agentstozBotMemory.ts): only the person saves it, here.
  const [memory,setMemory]=useState<MemoryNote|null>(null),[memoryOpen,setMemoryOpen]=useState(false),[memoryDraft,setMemoryDraft]=useState('');
  const [memoryBusy,setMemoryBusy]=useState(false),[memoryProblem,setMemoryProblem]=useState(''),[memorySaved,setMemorySaved]=useState(false);
  // 봇 루틴 (src/agentstozBotRoutines.ts): the person's scheduled requests to this bot.
  const [routinesOpen,setRoutinesOpen]=useState(false);
  const memoryRequest=useRef(0);
  const select=useCallback((next:ChatRoute)=>{
    if(location.current.botId!==next.botId){
      memoryRequest.current++;
      setConversations([]);setListedBot(null);setHistoryProblem('');setMemory(null);setMemoryOpen(false);setMemoryBusy(false);
      setMemoryProblem('');setMemorySaved(false);setRoutinesOpen(false);
    }
    location.current=next;
    setRoute(next);setPage(null);setProblem('');
  },[]);
  const alive=useRef(true);useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const sessionKnown=useRef(false);
  const bottom=useRef<HTMLLIElement|null>(null),pageActive=useRef(false);
  const showConversation=active&&(!embedded||requestedBot===botId);
  const bot=showConversation?bots?.find(b=>b.botId===botId)??null:null;
  const appliedOpen=useRef(openRevision);
  useLayoutEffect(()=>{
    const focusRequested=appliedOpen.current!==openRevision;
    appliedOpen.current=openRevision;
    if(requestedBot&&(location.current.botId!==requestedBot||focusRequested))select({botId:requestedBot,conversationId:null});
  },[requestedBot,openRevision,select]);
  const focus=rooms?.focus??null,appliedFocus=useRef(0);
  useLayoutEffect(()=>{
    if(!focus||!requestedBot||appliedFocus.current===focus.revision)return;
    appliedFocus.current=focus.revision;
    if(focus.conversationId)select({botId:requestedBot,conversationId:focus.conversationId});
    setMemoryOpen(false);setRoutinesOpen(focus.routines);
  },[focus,requestedBot,select]);

  const readBots=useCallback(async(signal?:AbortSignal)=>{
    const sequence=++botsRequest.current;
    const current=()=>alive.current&&!signal?.aborted&&botsRequest.current===sequence;
    try{
      const r=await botRequest(undefined,signal?AbortSignal.any([signal,AbortSignal.timeout(20_000)]):undefined);
      if(!current())return;
      setBots(Array.isArray(r.bots)?r.bots:[]);setProjects(Array.isArray(r.projects)?r.projects:[]);setListProblem('');
    }catch(e){if(current())setListProblem(readable(e,'봇 목록을 읽지 못했습니다. 잠시 뒤 다시 읽습니다.'));}
  },[]);
  useEffect(()=>{
    if(!visible)return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined;
    const tick=async()=>{
      await readBots(controller.signal);
      if(!controller.signal.aborted)timer=setTimeout(()=>void tick(),BOTS_MS);
    };
    void tick();
    return()=>{controller.abort();clearTimeout(timer);};
  },[readBots,visible]);
  // Opened again (a Workroom's 「대화 창 열기」 after `@봇이름`): re-read that bot's conversations and show the newest,
  // even when it is already the bot on screen.
  const [opened,setOpened]=useState(0);
  useEffect(()=>embedded?undefined:listenAgentstozBotSwitch(next=>{select({botId:next===BOT_KEY_NONE?null:next,conversationId:null});setOpened(n=>n+1);}),[embedded,select]);
  // A bot the window was opened for, or the first one, once the list is known.
  useEffect(()=>{if(!embedded&&bots?.length&&(!botId||!bots.some(b=>b.botId===botId)))select({botId:bots[0]!.botId,conversationId:null});},[embedded,bots,botId,select]);

  const readConversations=useCallback(async(id:string,pick:boolean)=>{
    const start=location.current,sequence=++listRequest.current;
    const current=()=>alive.current&&location.current.botId===id&&listRequest.current===sequence;
    try{
      const r=await botRequest({action:'conversations',bot:{botId:id}});if(!current())return;
      const list:BotConversationSummary[]=Array.isArray(r.conversations)?r.conversations:[];
      setConversations(list);setListedBot(id);setHistoryProblem('');
      if(pick&&location.current===start)select({botId:id,conversationId:list[0]?.id??null});
    }catch(e){if(current())setHistoryProblem(readable(e,'대화 목록을 읽지 못했습니다.'));}
  },[select]);
  const historyWasListed=useRef<string|null>(null);
  const openedHistory=useRef(openRevision);
  const canReadHistory=showConversation&&visible&&!!bot;
  useEffect(()=>{
    if(!botId||!canReadHistory)return;
    const revision=embedded?openRevision:opened;
    const pick=historyWasListed.current!==botId||openedHistory.current!==revision;
    historyWasListed.current=botId;openedHistory.current=revision;
    void readConversations(botId,pick&&location.current.conversationId===null);
  },[botId,canReadHistory,readConversations,embedded,openRevision,opened]);

  useEffect(()=>{
    if(!canReadHistory||!botId||!conversationId)return;
    const controller=new AbortController();
    const current=()=>alive.current&&!controller.signal.aborted&&location.current===route;
    let timer:ReturnType<typeof setTimeout>|null=null;
    const tick=async()=>{
      try{
        const r=await botRequest({action:'conversation',bot:{botId,conversationId}},AbortSignal.any([controller.signal,AbortSignal.timeout(20_000)]));
        const next:BotConversationPage=r.page;
        if(current()&&next.conversation.botId===botId&&next.conversation.id===conversationId){
          setPage(prior=>prior&&prior.conversation.revision>next.conversation.revision?prior:next);
          // The list row of this conversation follows what the page says (it was read only when the bot changed).
          setConversations(list=>list.map(c=>c.id===next.conversation.id&&c.revision<=next.conversation.revision?next.conversation:c));
          // A session that opened since the last bot list: read the list now, so 「터미널 보기」 is not off for 15 s.
          if(next.conversation.sessionId&&ACTIVE_STATES.has(next.conversation.state)&&!sessionKnown.current)void readBots();
        }
      }catch(e){if(current())setProblem(readable(e,'대화를 읽지 못했습니다.'));}
      if(!current())return;
      timer=setTimeout(()=>void tick(),pageActive.current?ACTIVE_MS:IDLE_MS);};
    void tick();return()=>{controller.abort();if(timer)clearTimeout(timer);};
  },[canReadHistory,botId,conversationId,route,readBots]);
  sessionKnown.current=!!bot?.session;
  pageActive.current=!!page&&(page.sending||ACTIVE_STATES.has(page.conversation.state));
  const lastSeq=page?.messages.at(-1)?.seq??0;
  useEffect(()=>{bottom.current?.scrollIntoView?.({block:'end'});},[lastSeq,conversationId]);

  const clearReceipt=(receipt:BotChatSendReceipt)=>{
    try{setSendReceipts(forgetBotChatSend(localStorage,receipt));}
    catch(e){setProblem(readable(e,'보관한 봇 전송 기록을 정리하지 못했습니다.'));}
  };
  const showRecordedMessage=(receipt:BotChatSendReceipt,next:BotConversationPage,start:ChatRoute)=>{
    clearReceipt(receipt);
    updateDraft(routeKey(receipt),prior=>{
      if(prior.pending?.requestId!==receipt.requestId)return prior;
      return {text:prior.text===prior.pending.text?'':prior.text,pending:null};
    });
    if(location.current===start){
      setProblem('');
      if(start.conversationId!==next.conversation.id)select({botId:receipt.botId,conversationId:next.conversation.id});
      setPage(prior=>prior&&prior.conversation.id===next.conversation.id&&prior.conversation.revision>next.conversation.revision?prior:next);
    }
    if(location.current.botId===receipt.botId)void readConversations(receipt.botId,false);
  };
  // The host records a message before it sends it, and the same request ID is never written twice: a message it has no
  // record of was not sent, and 「보내기」 with the kept draft sends it under that same ID.
  const notReceived=(receipt:BotChatSendReceipt)=>pending?.requestId===receipt.requestId&&pending.text===draft
    ?'봇이 이 메시지를 받은 기록이 없습니다 — 보내지 않았습니다. 「보내기」를 다시 누르면 같은 요청 번호로 보내므로 두 번 실행되지 않습니다.'
    :'봇이 이 메시지를 받은 기록이 없습니다 — 보내지 않았습니다. 필요하면 다시 적어 보내세요.';
  const checkSend=async(receipt:BotChatSendReceipt)=>{
    if(sending.current)return;
    const start=location.current,id=sentConversationId(receipt);
    sending.current=true;setBusy(true);setProblem('');setDismissibleReceipt('');
    try{
      const {page:next}: {page:BotConversationPage}=await botRequest({action:'conversation',bot:{botId:receipt.botId,conversationId:id}});
      if(!alive.current)return;
      if(next.conversation.botId!==receipt.botId||next.conversation.id!==id)throw Error('요청한 봇의 대화를 확인하지 못했습니다.');
      if(!next.messages.some(message=>message.role==='user'&&message.id===receipt.requestId)){
        if(location.current===start){setProblem(notReceived(receipt));setDismissibleReceipt(receipt.requestId);}
        return;
      }
      showRecordedMessage(receipt,next,start);
    }catch(e){if(alive.current&&location.current===start){
      // A new conversation takes the request ID as its id, so 「not found」 means the host never recorded this message.
      if(e instanceof BotRequestError&&e.status===404){setProblem(notReceived(receipt));setDismissibleReceipt(receipt.requestId);}
      else setProblem(readable(e,'봇 전송 결과를 확인하지 못했습니다. 잠시 뒤 다시 확인하세요.'));
    }}
    finally{sending.current=false;if(alive.current)setBusy(false);}
  };
  const send=async()=>{
    if(!bot||!canCompose||sending.current||!draft.trim())return;
    const start=location.current;
    const attempt=pending&&pending.text===draft?pending:{requestId:newRequestId(),text:draft};
    const receipt={botId:bot.botId,conversationId,requestId:attempt.requestId};
    try{setSendReceipts(rememberBotChatSend(localStorage,receipt));}
    catch(e){setProblem(readable(e,'봇 전송 번호를 보관하지 못했습니다. 작성 중인 메시지를 확인하세요.'));return;}
    sending.current=true;
    updateDraft(currentKey,prior=>({...prior,pending:attempt}));setBusy(true);setProblem('');setDismissibleReceipt('');
    try{
      const r=await botRequest({action:'send',bot:{botId:bot.botId,requestId:attempt.requestId,text:attempt.text,
        ...(conversationId?{conversationId,...(page?.conversation.id===conversationId?{expectedRevision:page.conversation.revision}:{})}:{})}});
      if(!alive.current)return;
      const next:BotConversationPage=r.page;
      if(next.conversation.botId!==bot.botId||next.conversation.id!==sentConversationId(receipt))throw Error('봇 요청의 대화를 확인하지 못했습니다.');
      showRecordedMessage(receipt,next,start);
    }catch(e){if(alive.current&&location.current===start)setProblem(readable(e,'봇 응답을 확인하지 못했습니다. 전송 결과를 확인하세요.'));}
    finally{sending.current=false;if(alive.current)setBusy(false);}
  };
  const openMemory=async()=>{
    if(!bot)return;
    const stamp=++memoryRequest.current,current=()=>alive.current&&location.current.botId===bot.botId&&stamp===memoryRequest.current;
    setMemoryOpen(true);setMemoryProblem('');setMemorySaved(false);setMemoryBusy(true);
    try{
      const r=await botRequest({action:'memory',bot:{botId:bot.botId}});if(!current())return;
      const note:MemoryNote=r.memory;setMemory(note);setMemoryDraft(note.text);
    }catch(e){if(current())setMemoryProblem(readable(e,'봇 기억을 읽지 못했습니다.'));}
    finally{if(current())setMemoryBusy(false);}
  };
  const saveMemory=async()=>{
    if(!bot||!memory||memoryBusy)return;
    const stamp=++memoryRequest.current,current=()=>alive.current&&location.current.botId===bot.botId&&stamp===memoryRequest.current;
    setMemoryBusy(true);setMemoryProblem('');setMemorySaved(false);
    try{
      const r=await botRequest({action:'memory-save',bot:{botId:bot.botId,expectedRevision:memory.revision,text:memoryDraft}});if(!current())return;
      setMemory(r.memory);setMemoryDraft(r.memory.text);setMemorySaved(true);
    }catch(e){if(current())setMemoryProblem(readable(e,'봇 기억을 저장하지 못했습니다.'));}
    finally{if(current())setMemoryBusy(false);}
  };
  const memoryBytes=utf8Length(memoryDraft.trim());
  // 「봇 만들기」·「설정 열기」: the main window opens 아젠투지 설정 → 아젠투지봇, where bots are made and turned on.
  const showSettings=()=>{void requestAgentstozBotsAction({kind:'bot-settings',bot:BOT_KEY_NONE}).catch(e=>{const text=readable(e,'본창으로 넘기지 못했습니다.');setListProblem(text);setProblem(text);});};
  const showTerminal=()=>{if(bot)void requestAgentstozBotsAction({kind:'bot-terminal',bot:bot.botId}).catch(e=>setProblem(readable(e,'본창으로 넘기지 못했습니다.')));};
  // 「모든 자동화」: the main window opens 「자동화 · 이 Mac」 (every bot's routines with the workroom schedules).
  const showAutomations=()=>{void requestAgentstozBotsAction({kind:'automations',bot:BOT_KEY_NONE}).catch(e=>setProblem(readable(e,'본창으로 넘기지 못했습니다.')));};
  const usable=!!bot&&bot.enabled&&bot.launch.ok;
  const canCompose=usable&&(conversationId?page?.conversation.id===conversationId:listedBot===botId);
  const unusable=!bot?'':!bot.enabled?'꺼진 봇입니다. 아젠투지 설정 → 아젠투지봇에서 켭니다.':!bot.launch.ok?bot.launch.reason:'';
  const working=!!page&&(page.sending||ACTIVE_STATES.has(page.conversation.state))&&page.messages.at(-1)?.role==='user';
  const refused=new Set(page?.messages.filter(message=>message.role==='system'&&message.kind==='notice'&&message.id.startsWith('problem_'))
    .map(message=>message.id.slice('problem_'.length)));

  const createSelected=rooms?.creating||embedded&&active&&requestedBot===null&&bots?.length===0;
  const list=<>
      {rooms&&<div className="botchat-list__section"><span>이 기기의 봇</span>
        <button type="button" className="botchat-link" data-testid="rooms-create-bot" aria-current={rooms.creating?'page':undefined} onClick={rooms.onCreate}><Plus size={14} aria-hidden/>봇 만들기</button>
      </div>}
      {listProblem&&<p role="alert" className="botchat-note botchat-note--alert">{listProblem}</p>}
      {bots===null&&!listProblem&&<p className="botchat-note">불러오는 중…</p>}
      {!rooms&&bots?.length===0&&<div className="botchat-note" data-testid="bot-chat-empty"><p>아직 봇이 없습니다. 본창의 아젠투지 설정 → 아젠투지봇에서 만듭니다.</p>
        <button type="button" className="botchat-button botchat-button--primary" data-testid="bot-chat-create" onClick={showSettings}><Settings size={15} aria-hidden/> 봇 만들기</button></div>}
      <ul className="botchat-list__items">{bots?.map(b=><li key={b.botId}>
        <button type="button" className="botchat-item" aria-current={showConversation&&b.botId===botId?'page':undefined} data-testid="bot-chat-bot" onClick={()=>{if(rooms)rooms.onOpen(b.botId);else if(b.botId!==botId)select({botId:b.botId,conversationId:null});}}>
          <Bot size={16} className="botchat-item__icon" aria-hidden/>
          <span className="botchat-item__body"><span className="botchat-item__name">{b.name}</span><span className="botchat-item__meta">{botStatusLine(b)}</span></span>
        </button>
        {showConversation&&b.botId===botId&&<ul className="botchat-conversations" aria-label={`${b.name} 대화`}>
          <li><button type="button" className="botchat-conversation" aria-current={conversationId===null?'page':undefined} data-testid="bot-chat-new" onClick={()=>select({botId,conversationId:null})}>
            <MessageSquarePlus size={14} aria-hidden/> 새 대화</button></li>
          {conversations.map(c=><li key={c.id}><button type="button" className="botchat-conversation" aria-current={c.id===conversationId?'page':undefined} data-testid="bot-chat-conversation"
            onClick={()=>{if(c.id!==conversationId)select({botId,conversationId:c.id});}}><span className="botchat-conversation__title">{c.title||'제목 없는 대화'}</span><span className="botchat-conversation__state">{STATE_TEXT[c.state]??c.state}</span></button></li>)}
        </ul>}
      </li>)}</ul>
    </>;
  const chat=createSelected?<section className="botchat-create" aria-label="이 기기에 봇 만들기">
    {bots&&<BotCreateForm request={requestBotSettings} projects={projects} disabled={false} onCreated={id=>{
      void readBots();
      rooms?.onOpen(id);
    }}/>}
  </section>:
    !bot?<div className="botchat-center"><p>{embedded&&requestedBot?(bots?'이 기기에 등록된 봇을 찾지 못했습니다.':'봇을 불러오는 중…'):bots?.length?'목록에서 봇을 고르세요.':'봇을 만들면 여기서 대화합니다.'}</p>
        {bots?.length===0&&<button type="button" className="botchat-button botchat-button--primary" data-testid="bot-chat-create-center" onClick={showSettings}><Settings size={15} aria-hidden/> 봇 만들기</button>}</div>:<>
        <header className="botchat-head">
          <div className="botchat-head__title"><h2>{bot.name}</h2><p className="botchat-head__sub">{botStatusLine(bot)}{page?` · ${STATE_TEXT[page.conversation.state]??page.conversation.state}`:''}</p></div>
          <div className="botchat-head__actions">
            <button type="button" className="botchat-button" data-testid="bot-chat-memory" aria-expanded={memoryOpen} onClick={()=>memoryOpen?setMemoryOpen(false):void openMemory()}><BookMarked size={15} aria-hidden/> 기억</button>
            <button type="button" className="botchat-button" data-testid="bot-chat-routines" aria-expanded={routinesOpen} onClick={()=>setRoutinesOpen(!routinesOpen)}><CalendarClock size={15} aria-hidden/> 루틴</button>
            <button type="button" className="botchat-button" data-testid="bot-chat-terminal" disabled={!bot.session} onClick={showTerminal} title={bot.session?'본창에서 이 봇의 터미널을 엽니다':'열린 봇 세션이 없습니다'}><SquareTerminal size={15} aria-hidden/> 터미널 보기</button>
          </div>
        </header>
        {memoryOpen&&<section className="botchat-memory" aria-label={`${bot.name}의 기억`} data-testid="bot-chat-memory-panel">
          <p className="botchat-memory__hint">이 봇이 새 세션을 열 때마다 첫 요청에 함께 싣는 메모입니다. 대화에서 ‘기억해: …’라고 요청하면 이 봇의 기억에 자동으로 저장합니다. 비밀번호·토큰은 적지 마세요.</p>
          <textarea aria-label={`${bot.name}의 기억`} data-testid="bot-chat-memory-input" className="botchat-memory__input" rows={5} value={memoryDraft} disabled={!memory||memoryBusy}
            placeholder={memory?'예: 보고는 세 줄로. 1호는 집 Mac, 3호는 회사 Mac.':''} onChange={e=>{setMemoryDraft(e.target.value);setMemorySaved(false);}}/>
          <div className="botchat-memory__row">
            <span className={`botchat-memory__count${memoryBytes>MEMORY_BYTES?' botchat-memory__count--over':''}`}>{memoryBytes.toLocaleString('en-US')} / {MEMORY_BYTES.toLocaleString('en-US')}바이트</span>
            {memorySaved&&<span className="botchat-memory__saved" role="status">저장했습니다.</span>}
            <button type="button" className="botchat-button" onClick={()=>setMemoryOpen(false)}>닫기</button>
            <button type="button" className="botchat-button botchat-button--send" data-testid="bot-chat-memory-save" disabled={!memory||memoryBusy||memoryBytes>MEMORY_BYTES||memoryDraft.trim()===memory.text} onClick={()=>void saveMemory()}>저장</button>
          </div>
          {memoryProblem&&<p role="alert" className="botchat-note botchat-note--alert" data-testid="bot-chat-memory-problem">{memoryProblem} {memoryProblem.includes('바뀌었습니다')&&<button type="button" className="botchat-link" onClick={()=>void openMemory()}>다시 불러오기</button>}</p>}
        </section>}
        {routinesOpen&&<AgentsToZBotRoutinesPanel bot={bot} request={botRequest} onClose={()=>setRoutinesOpen(false)} onShowAll={showAutomations}
          onOpenConversation={id=>{select({botId:bot.botId,conversationId:id});void readConversations(bot.botId,false);}}/>}
        <ol className="botchat-messages" data-testid="bot-chat-messages" aria-live="polite">
          {!page&&<li className="botchat-intro"><p>무엇이든 맡기세요. 아젠투지 관리(프로젝트·워크룸·커뮤니티 기기)부터 웹 정보 정리, 파일 요약, 컴퓨터 조작까지 이 봇의 도구로 합니다.</p>
            <p className="botchat-intro__small">봇은 이 Mac의 {bot.brain.agent==='codex'?'Codex':bot.brain.agent==='claude'?'Claude':bot.brain.agent==='hermes'?'Hermes':'Antigravity'} 세션에서 일하고, 지우기·바깥으로 보내기는 먼저 묻습니다.</p></li>}
          {page?.statusUnverified&&<li className="botchat-notice" data-testid="bot-chat-host-status">이 창에서 이전 봇 실행 상태를 확인하지 못했습니다. 원래 터미널에서 결과를 확인하세요. 같은 요청은 자동으로 다시 보내지 않습니다.</li>}
          {page?.nextBefore&&<li className="botchat-notice">앞의 대화는 생략했습니다.</li>}
          {page?.messages.map(m=>m.role==='system'&&m.kind!=='question'?<li key={m.id} className="botchat-notice" data-testid="bot-chat-notice">{m.text}</li>
            :<li key={m.id} className={`botchat-msg botchat-msg--${m.role==='user'?'user':m.kind==='question'?'question':'bot'}`} data-testid={m.role==='user'?'bot-chat-user':m.kind==='question'?'bot-chat-question':'bot-chat-reply'}>
              <div className="botchat-msg__bubble">{m.text}</div>
              {m.role==='user'&&m.delivery!=='written'&&<span className="botchat-msg__meta">{m.delivery==='recorded'&&refused.has(m.id)?'보내지 않음':m.delivery==='recorded'&&page.sending?'보내는 중':'보냈는지 확인 필요 — 자동으로 다시 보내지 않습니다'}</span>}
              {m.kind==='question'&&!page.statusUnverified&&<button type="button" className="botchat-button botchat-msg__action" onClick={showTerminal}>터미널에서 답하기</button>}
            </li>)}
          {working&&<li className="botchat-working" data-testid="bot-chat-working">{page!.repliesInChat?'봇이 일하는 중…':<>이 AI의 답은 터미널에 나옵니다. <button type="button" className="botchat-link" onClick={showTerminal}>터미널 보기</button></>}</li>}
          <li className="botchat-end" aria-hidden ref={bottom}/>
        </ol>
        <form className="botchat-composer" onSubmit={e=>{e.preventDefault();void send();}}>
          {historyProblem&&<p role="alert" className="botchat-note botchat-note--alert">{historyProblem}{' '}
            <button type="button" className="botchat-link" onClick={()=>void readConversations(bot.botId,listedBot!==bot.botId)}>다시 읽기</button></p>}
          {(problem||unusable)&&<p role="alert" className="botchat-note botchat-note--alert" data-testid="bot-chat-problem">{unusable||problem}
            {!!bot&&!bot.enabled&&<button type="button" className="botchat-button" data-testid="bot-chat-settings" onClick={showSettings}><Settings size={15} aria-hidden/> 설정 열기</button>}</p>}
          {receiptToCheck&&<p className="botchat-note" data-testid="bot-chat-pending-send">
            <button type="button" className="botchat-link" data-testid="bot-chat-check-send" disabled={busy}
              onClick={()=>void checkSend(receiptToCheck)}>전송 결과 확인{botReceipts.length>1?` · ${botReceipts.length}건`:''}</button>
            {dismissibleReceipt===receiptToCheck.requestId&&<> {' '}<button type="button" className="botchat-link" disabled={busy}
              onClick={()=>{clearReceipt(receiptToCheck);setDismissibleReceipt('');setProblem('');}}>이 확인 닫기</button></>}
          </p>}
          <div className="botchat-composer__row">
            <textarea aria-label={`${bot.name}에게 보낼 메시지`} data-testid="bot-chat-input" className="botchat-composer__input" rows={2} value={draft} disabled={!canCompose}
              placeholder={canCompose?'메시지를 적고 Enter로 보냅니다(줄바꿈은 Shift+Enter)':''} onChange={e=>{const text=e.target.value;updateDraft(currentKey,prior=>({...prior,text}));}}
              onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229){e.preventDefault();void send();}}}/>
            <button type="submit" className="botchat-button botchat-button--send" data-testid="bot-chat-send" disabled={!canCompose||busy||!draft.trim()}><Send size={15} aria-hidden/> 보내기</button>
          </div>
        </form>
      </>;
  if(rooms)return rooms.render(list,<section className="botchat-view botchat-embedded" data-testid="bot-chat-app">{chat}</section>);
  return <div className="botchat-app" data-testid="bot-chat-app">
    <nav className="botchat-list" aria-label="아젠투지봇">
      <div className="botchat-list__head"><h1>아젠투지봇</h1></div>
      {list}
    </nav>
    <main className="botchat-view">{chat}</main>
  </div>;
}
