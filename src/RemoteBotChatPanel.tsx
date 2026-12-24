import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {botChatSendReceipts,forgetBotChatSend,rememberBotChatSend,sentConversationId,type BotChatSendReceipt} from './botChatSendReceipts';
import {commonMemoryUuid} from './commonMemoryCrypto';
import {
  MOBILE_BOT_CHAT_ACTION,MOBILE_BOT_CHAT_TARGET,normalizeMobileBotChatResult,
  type MobileBotChatBot,type MobileBotChatConversation,type MobileBotChatMessage,type MobileBotChatPage,type MobileBotChatRequest,
} from './mobileBotChatProtocol';
import type {TerminalSendOptions} from './remoteControlRelayController';
import type {MobileWorkspaceRequest} from './mobileWorkspaceProtocol';
import {workroomThreadText} from './workroomThreadProtocol';
import {ladderStepFromBot,observeLadder,type LadderTrack} from './requestLadder';
import {RequestAlertsSwitch,RequestLadderView,requestAlertsSender,watchRequest} from './RequestLadderView';
import {phoneDateTime} from './phoneTime';
import {BOT_SEND_MISSING_TEXT,BOT_SEND_UNKNOWN_TEXT,remoteBotsEmptyText,remoteBotsHostLine,remoteBotsLabel} from './remoteBotChatText';

const working=(page:MobileBotChatPage|null)=>!!page&&(page.sending||page.conversation.state==='starting'||page.conversation.state==='running');
const describe=(error:unknown)=>error instanceof Error?error.message:'봇 대화를 읽지 못했습니다.';
const stateLabels={starting:'보내는 중',running:'봇이 작업 중', 'needs-answer':'입력 대기',completed:'답변 완료',failed:'보내지 못함',unknown:'결과 확인 필요',closed:'닫힌 대화'};
type Route={bot:MobileBotChatBot;conversationId:string|null};
type PageList<T>={rows:T[];next:number|null};
type Pending={receipt:BotChatSendReceipt; request:Extract<MobileBotChatRequest,{kind:'send'}>};

export function RemoteBotChatPanel({online,storageScope,transport,onClose,onTerminal,hostName}:{
  online:boolean;
  /** The connected Mac's name, as the phone already has it: the bots run there, not on this phone. */
  hostName?:string|null;
  storageScope:string;
  transport:(request:MobileWorkspaceRequest,options?:TerminalSendOptions)=>Promise<unknown>;
  onClose:()=>void;
  onTerminal:(ref:NonNullable<MobileBotChatPage['terminal']>,answer:boolean)=>void;
}){
  const prefix='agentstoz.mobile-bot-send.v1.'+encodeURIComponent(storageScope)+'.';
  const [bots,setBots]=useState<PageList<MobileBotChatBot>|null>(null);
  const [history,setHistory]=useState<PageList<MobileBotChatConversation>|null>(null);
  const [route,setRoute]=useState<Route|null>(null);
  const current=useRef(route);
  const live=useRef(false);
  const [page,setPage]=useState<MobileBotChatPage|null>(null);
  const activePage=useRef<MobileBotChatPage|null>(null);
  const [older,setOlder]=useState<MobileBotChatMessage[]>([]);
  const [before,setBefore]=useState<number|null>(null);
  const [draft,setDraft]=useState('');
  const [problem,setProblem]=useState('');
  const [loading,setLoading]=useState(false);
  const [reload,setReload]=useState(0);
  const [busy,setBusy]=useState(false);
  const busyNow=useRef(false);
  const [receipts,setReceipts]=useState<BotChatSendReceipt[]>([]);
  const [recoverable,setRecoverable]=useState('');
  const attempts=useRef(new Map<string,Pending>());
  const end=useRef<HTMLDivElement|null>(null);

  const ask=useCallback(async(botChat:MobileBotChatRequest,requestId=commonMemoryUuid(),options:TerminalSendOptions={pressed:true})=>{
    const response=await transport({operation:'workspace',requestId,targetId:MOBILE_BOT_CHAT_TARGET,workspace:{action:MOBILE_BOT_CHAT_ACTION,botChat}},options);
    if(!response||typeof response!=='object'||!('botChat' in response))throw Error('봇 대화 응답을 받지 못했습니다.');
    const value=normalizeMobileBotChatResult(response.botChat);
    if(value.kind!==botChat.kind)throw Error('요청한 봇 대화 응답과 일치하지 않습니다.');
    return value;
  },[transport]);

  // 진행 단계 (src/requestLadder.ts) of the conversation's newest request from the person: each time is when this phone first saw that state.
  const [ladder,setLadder]=useState<{key:string;track:LadderTrack}|null>(null);
  function updatePage(next:MobileBotChatPage){
    if(activePage.current?.conversation.id===next.conversation.id&&activePage.current.conversation.revision>next.conversation.revision)return;
    activePage.current=next;
    setPage(next);
    const mine=[...next.messages].reverse().find(message=>message.role==='user');
    if(!mine){setLadder(null);return;}
    const key=next.conversation.id+':'+mine.id;
    try{
      const tracks=observeLadder(localStorage,'agentstoz.mobile-bot-ladder.v1.'+encodeURIComponent(storageScope),[{id:key,step:ladderStepFromBot(next.conversation.state)}],Date.now());
      setLadder(tracks[key]?{key,track:tracks[key]!}:null);
    }catch{setLadder(null);}
  }
  const alertSend=requestAlertsSender(transport,MOBILE_BOT_CHAT_TARGET);

  function select(next:Route|null){
    if(busyNow.current)return;
    current.current=next;
    setRoute(next);
    activePage.current=null;
    setPage(null);setHistory(null);setOlder([]);setBefore(null);setProblem('');setRecoverable('');
  }

  useEffect(()=>{
    live.current=true;
    try{setReceipts(botChatSendReceipts(localStorage,prefix));}
    catch(error){setProblem(describe(error));}
    return()=>{live.current=false;};
  },[prefix]);

  useEffect(()=>{
    if(!online||route)return;
    let active=true;
    setLoading(true);
    void ask({kind:'list'}).then(result=>{
      if(active&&result.kind==='list'){setBots({rows:result.bots,next:result.nextOffset});setProblem('');}
    },error=>{if(active)setProblem(describe(error));}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[online,route,ask,reload]);

  useEffect(()=>{
    if(!online||!route||route.conversationId)return;
    let active=true;
    setLoading(true);
    void ask({kind:'conversations',botId:route.bot.id}).then(result=>{
      if(active&&result.kind==='conversations'){setHistory({rows:result.conversations,next:result.nextOffset});setProblem('');}
    },error=>{if(active)setProblem(describe(error));}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[ask,online,route,reload]);

  useEffect(()=>{
    if(!online||!route?.conversationId)return;
    const {bot,conversationId}=route;
    const controller=new AbortController();
    let active=true,running=false,timer:ReturnType<typeof setTimeout>|undefined;
    const tick=async()=>{
      if(!active||running||document.hidden)return;
      running=true;
      try{
        const result=await ask({kind:'read',botId:bot.id,conversationId},undefined,{historyReadSignal:controller.signal,resultAttempts:5});
        if(active&&current.current===route&&result.kind==='read')updatePage(result.page);
      }catch(error){if(active&&current.current===route&&!busyNow.current)setProblem(describe(error));}
      finally{
        running=false;
        if(active&&!document.hidden)timer=setTimeout(()=>void tick(),working(activePage.current)?2500:12000);
      }
    };
    const visibility=()=>{clearTimeout(timer);if(!document.hidden)void tick();};
    void tick();
    document.addEventListener('visibilitychange',visibility);
    return()=>{active=false;controller.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',visibility);};
  },[ask,online,route,reload]);

  const latest=page?.messages.at(-1)?.seq;
  useEffect(()=>{
    end.current?.scrollIntoView?.({block:'nearest'});
  },[latest,route?.conversationId]);

  const pending=route?receipts.find(receipt=>receipt.botId===route.bot.id&&(
    route.conversationId===receipt.conversationId||route.conversationId===sentConversationId(receipt)
  )):undefined;

  function accepted(receipt:BotChatSendReceipt,next:MobileBotChatPage){
    const route=current.current;
    if(!route||route.bot.id!==receipt.botId||next.conversation.id!==sentConversationId(receipt))throw Error('요청한 봇 대화를 확인하지 못했습니다.');
    setReceipts(forgetBotChatSend(localStorage,receipt,prefix));
    attempts.current.delete(receipt.requestId);
    if(route.conversationId!==next.conversation.id){
      const moved={bot:route.bot,conversationId:next.conversation.id};
      current.current=moved;setRoute(moved);setOlder([]);setBefore(null);
    }
    updatePage(next);setDraft('');setProblem('');setRecoverable('');
    void watchRequest(alertSend,{kind:'bot',botId:receipt.botId,conversationId:next.conversation.id});
  }

  async function sendAttempt({receipt,request}:Pending){
    if(!online||busyNow.current)return;
    busyNow.current=true;setBusy(true);setProblem('');setRecoverable('');
    try{
      setReceipts(rememberBotChatSend(localStorage,receipt,prefix));
      attempts.current.set(receipt.requestId,{receipt,request});
      const result=await ask(request,receipt.requestId);
      if(live.current&&result.kind==='send')accepted(receipt,result.page);
    }catch(error){
      if(live.current)setProblem(describe(error)+' '+BOT_SEND_UNKNOWN_TEXT);
    }finally{busyNow.current=false;if(live.current)setBusy(false);}
  }

  function send(event:FormEvent){
    event.preventDefault();
    if(!route||!route.bot.enabled||pending||working(page)||(!page&&route.conversationId!==null))return;
    try{
      const text=workroomThreadText(draft);
      const requestId='msg_'+commonMemoryUuid().replaceAll('-','');
      const receipt={botId:route.bot.id,conversationId:route.conversationId,requestId};
      const request:Pending['request']={kind:'send',botId:receipt.botId,text,...(page?{conversationId:page.conversation.id,expectedRevision:page.conversation.revision}:{})};
      void sendAttempt({receipt,request});
    }catch(error){setProblem(describe(error));}
  }

  async function checkReceipt(receipt:BotChatSendReceipt){
    if(!online||busyNow.current)return;
    busyNow.current=true;setBusy(true);setProblem('');setRecoverable('');
    try{
      const conversationId=sentConversationId(receipt);
      const result=await ask({kind:'receipt',botId:receipt.botId,conversationId,requestId:receipt.requestId});
      if(!live.current||result.kind!=='receipt')return;
      if(result.delivery==='missing'){
        setRecoverable(receipt.requestId);
        setProblem(BOT_SEND_MISSING_TEXT);
        return;
      }
      if(result.delivery==='pending'){
        setProblem('Mac에서 원래 전송을 처리하는 중입니다.');
        return;
      }
      const next=await ask({kind:'read',botId:receipt.botId,conversationId});
      if(live.current&&next.kind==='read')accepted(receipt,next.page);
    }catch(error){if(live.current)setProblem(describe(error));}
    finally{busyNow.current=false;if(live.current)setBusy(false);}
  }

  async function more(){
    if(busyNow.current||!online)return;
    const selected=current.current;
    const cursor=before??page?.nextBefore??null;
    busyNow.current=true;setBusy(true);setProblem('');
    try{
      if(selected?.conversationId&&cursor!==null){
        const result=await ask({kind:'read',botId:selected.bot.id,conversationId:selected.conversationId,beforeSeq:cursor});
        if(live.current&&result.kind==='read'){setOlder(rows=>[...result.page.messages,...rows]);setBefore(result.page.nextBefore??0);}
      }else if(selected&&history?.next!=null){
        const result=await ask({kind:'conversations',botId:selected.bot.id,offset:history.next});
        if(live.current&&result.kind==='conversations')setHistory({rows:[...history.rows,...result.conversations],next:result.nextOffset});
      }else if(!selected&&bots?.next!=null){
        const result=await ask({kind:'list',offset:bots.next});
        if(live.current&&result.kind==='list')setBots({rows:[...bots.rows,...result.bots],next:result.nextOffset});
      }
    }catch(error){if(live.current)setProblem(describe(error));}
    finally{busyNow.current=false;if(live.current)setBusy(false);}
  }

  const [creating,setCreating]=useState(false);
  const back=()=>{
    if(busyNow.current)return;
    if(creating||route?.conversationId){setCreating(false);select(route?{bot:route.bot,conversationId:null}:null);setDraft('');}
    else if(route){select(null);setDraft('');}
    else onClose();
  };
  const inChat=!!route&&(creating||!!route.conversationId);
  const rows=[...new Map([...older,...(page?.messages??[])].map(row=>[row.seq,row])).values()];
  const waiting=page?.conversation.state==='needs-answer';
  const hasMore=inChat?!!(before??page?.nextBefore):route?history?.next!=null:bots?.next!=null;

  return <section className="remote-bot-chat" aria-label="아젠투지봇 대화" data-testid="mobile-bot-chat">
    <header className="remote-bot-heading"><button type="button" className="remote-secondary" onClick={back} disabled={busy}>{inChat?'대화 목록':route?'봇 목록':'아젠투지 대화'}</button>
      <h2>{route?.bot.name??remoteBotsLabel(hostName)}</h2>
      {page?.terminal&&<button type="button" className="remote-secondary" onClick={()=>onTerminal(page.terminal!,waiting)}>{waiting?'터미널에서 답하기':'터미널 보기'}</button>}
    </header>
    <p className="remote-bot-host" data-testid="mobile-bot-chat-host">{remoteBotsHostLine(hostName)}</p>
    {!online&&<p role="status">Mac 연결을 기다리는 중입니다.</p>}
    {loading&&!inChat&&<p role="status">불러오는 중…</p>}
    {problem&&<p role="alert">{problem} {!busy&&!loading&&!pending&&<button type="button" className="remote-secondary" onClick={()=>{setProblem('');setReload(n=>n+1);}}>새로고침</button>}</p>}
    {!route&&bots&&<ul className="remote-bot-list" aria-label="봇 목록">
      {bots.rows.map(bot=><li key={bot.id}><button type="button" className="remote-secondary" disabled={busy} onClick={()=>select({bot,conversationId:null})}>{bot.name}<span>{bot.agent}{!bot.enabled?' · 꺼짐':''}</span></button></li>)}
    </ul>}
    {!route&&bots?.rows.length===0&&<p data-testid="mobile-bot-chat-empty">{remoteBotsEmptyText(hostName)}</p>}
    {route&&!inChat&&<>
      <button type="button" className="remote-secondary" disabled={!online||busy||!route.bot.enabled} onClick={()=>{setCreating(true);setProblem('');}}>새 대화</button>
      {history&&<ul className="remote-bot-list" aria-label="이전 대화">{history.rows.map(item=><li key={item.id}><button type="button" className="remote-secondary" disabled={busy} onClick={()=>select({bot:route.bot,conversationId:item.id})}>{item.title}<span>{stateLabels[item.state]}</span></button></li>)}</ul>}
      {history?.rows.length===0&&<p>저장된 대화가 없습니다.</p>}
    </>}
    {hasMore&&<button type="button" className="remote-secondary" onClick={()=>void more()} disabled={!online||busy}>{inChat?'이전 메시지':'더 보기'}</button>}
    {inChat&&route&&<>
      {page&&(working(page)||waiting||page.conversation.state==='unknown')&&<p role="status">{stateLabels[page.conversation.state]}</p>}
      {ladder&&page&&ladder.key.startsWith(page.conversation.id+':')&&<RequestLadderView track={ladder.track} format={(ms:number)=>phoneDateTime(ms)}/>}
      {!route.bot.repliesInChat&&<p>이 봇의 답변은 터미널에서 볼 수 있습니다.</p>}
      <ul className="remote-bot-messages" aria-label="대화 메시지">
        {rows.map(message=><li key={message.id} data-role={message.role}>
          <span className="remote-bot-speaker">{message.role==='user'?'나':message.role==='assistant'?route.bot.name:'알림'}</span>
          <div>{message.text}</div>
          {message.role==='user'&&message.delivery!=='written'&&<small>{page?.sending?'보내는 중':'전송 결과는 대화의 알림에서 확인하세요.'}</small>}
        </li>)}
      </ul>
      <div ref={end}/>
      {pending&&<div className="remote-bot-receipt">
        <button type="button" className="remote-secondary" disabled={!online||busy} onClick={()=>void checkReceipt(pending)}>전송 결과 확인</button>
        {recoverable===pending.requestId&&attempts.current.has(pending.requestId)&&<button type="button" className="remote-secondary" disabled={!online||busy} onClick={()=>void sendAttempt(attempts.current.get(pending.requestId)!)}>같은 요청 다시 보내기</button>}
        {recoverable===pending.requestId&&<button type="button" className="remote-secondary" disabled={busy} onClick={()=>{
          if(!window.confirm('Mac에 전송 기록이 아직 없습니다. 이 휴대폰에서 전송 확인을 닫을까요?'))return;
          try{
            setReceipts(forgetBotChatSend(localStorage,pending,prefix));attempts.current.delete(pending.requestId);
            setRecoverable('');setProblem('');setReload(n=>n+1);
          }catch(error){setProblem(describe(error));}
        }}>전송 확인 닫기</button>}
      </div>}
      <RequestAlertsSwitch send={alertSend}/>
      <form className="remote-bot-compose" onSubmit={send}>
        <label htmlFor="remote-bot-draft">메시지</label>
        <textarea id="remote-bot-draft" rows={3} value={draft} onChange={event=>setDraft(event.target.value)} disabled={busy||!!pending}/>
        <button type="submit" className="remote-primary" disabled={!online||busy||!draft.trim()||!!pending||!route.bot.enabled||working(page)||waiting||(!page&&!!route.conversationId)||page?.conversation.state==='closed'}>보내기</button>
      </form>
    </>}
  </section>;
}
