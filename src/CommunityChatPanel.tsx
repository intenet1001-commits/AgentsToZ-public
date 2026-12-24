import React,{memo,useCallback,useEffect,useRef,useState} from 'react';
import {Send,Users} from 'lucide-react';
import {manageAgentDialogue} from './AgentDialoguePanel';
import {openAgentstozRoomsWindow} from './agentstozRoomsWindow';
import {sendIdFor,type PendingSend} from './agentstozRoomsTimeline';
import {COMMUNITY_KIND_LABEL,communityMessagePreview} from './communityMessageView';
import {LOCAL_COMMUNITY_MESSAGE_LIMIT,LOCAL_COMMUNITY_TEXT_LIMIT,REMOTE_COMMUNITY_SEND_LIMIT,isWorkroomCommunitySendBinding,mergeRemoteCommunityMessages,normalizeRemoteCommunityState,type RemoteCommunityState} from './remoteCommunity';
/** 서버가 맥 한도로 내보내므로 검사기도 같은 한도로 읽어야 한다 — 기본값(휴대폰)이면 통째로 거절한다. */
const LOCAL_LIMITS={messages:LOCAL_COMMUNITY_MESSAGE_LIMIT,text:LOCAL_COMMUNITY_TEXT_LIMIT};

/**
 * 맥의 커뮤니티 대화창 (2026-10-05).
 *
 * 폰에만 대화창이 있어서(`RemoteCommunityPanel`) 맥에서는 입장·멤버 확인만 되고 **주고받는 일은 AI에게
 * 시켜야** 했다. 같은 일을 맥 화면에서 직접 하도록 워크룸의 「기기」 줄 바로 아래에 둔다.
 *
 * ⚠️ **접혀 있는 동안은 아무 것도 두드리지 않는다.** 읽지 않음 개수는 워크룸이 이미 15초마다 하는
 * 기기 조회가 싣고 오고(`controlDevices`가 부르는 `community-status`의 덤), 메시지 조회는 **펼친 뒤에만**
 * 12초 주기로 돈다. 워크룸은 이 앱에서 가장 빽빽한 화면이라, 읽을 것이 없을 때 한 줄만 차지해야 한다.
 *
 * 서버가 폰과 **같은 모양**(`remoteCommunityState`)으로 내보내므로 정규화·합치기는 폰 것을 그대로 쓴다.
 */
const POLL_MS=12_000;

type CommunityAudience={roomId:string;sendBinding?:string};
function sameAudience(left:CommunityAudience|null,right:CommunityAudience|null):boolean{
  return left?.roomId===right?.roomId&&left?.sendBinding===right?.sendBinding;
}
function communityReply(value:{community?:unknown;sendBinding?:unknown}){
  const state=normalizeRemoteCommunityState(value.community,LOCAL_LIMITS);
  if(value.sendBinding!==undefined&&!isWorkroomCommunitySendBinding(value.sendBinding))
    throw Error('커뮤니티 대화 연결을 확인하지 못했습니다.');
  const audience=state.inside&&state.roomId?{roomId:state.roomId,sendBinding:value.sendBinding}:null;
  return {state,audience};
}


/**
 * ⚠️ 입력칸은 **따로 떼어 memo**한다. 메시지 폴링이 상태를 갈아끼울 때마다 입력칸까지 다시 그려지면,
 * 한글 IME가 조합 중인 글자를 들고 있는 동안 그 subtree가 건드려진다(VOC 2026-10-05 「타이핑이 잘 안 된다」).
 * 초안은 여기 안에서만 산다 — 밖에서 값을 내려 주지 않으므로 조합 중 값이 뒤집힐 길이 없다.
 * 조합 중에는 부모의 읽기도 쉬게 한다(`onComposing`).
 */
const CommunityCompose=memo(function CommunityCompose({busy,retryText,onSend,onComposing}:{
  busy:boolean;retryText:string|null;onSend:(text:string)=>Promise<boolean>;onComposing:(active:boolean)=>void;
}){
  const [draft,setDraft]=useState('');
  const field=useRef<HTMLTextAreaElement|null>(null);
  // ⚠️ **보낸 뒤에만** 비운다. 먼저 비우면 실패했을 때 쓰던 글이 사라진다.
  const submit=()=>{const text=draft.trim();if(!text||busy)return;void onSend(text).then(sent=>{if(sent)setDraft('');});};
  const bytes=new TextEncoder().encode(draft).length;
  const over=bytes>REMOTE_COMMUNITY_SEND_LIMIT;
  return <div className="ai-terminal-community-compose">
    <textarea ref={field} aria-label="아젠투지 대화에 보낼 내용" data-testid="workroom-community-draft" rows={2}
      placeholder="다른 아젠투지들에게 보낼 내용 · 아젠투지 대화에 남깁니다"
      value={draft} disabled={busy}
      onCompositionStart={()=>onComposing(true)} onCompositionEnd={()=>onComposing(false)}
      onChange={event=>setDraft(event.target.value)}/>
    <button type="button" className="ai-terminal-btn ai-terminal-start" data-testid="workroom-community-send"
      disabled={busy||!draft.trim()||over} onClick={submit}><Send size={13}/>{busy?'보내는 중…':draft.trim()===retryText?'같은 요청 다시 보내기':'보내기'}</button>
    {/* 글자 수가 아니라 **바이트**다 — 한글은 글자당 3바이트라 2,000자로 막으면 서버가 먼저 거절한다. */}
    {bytes>REMOTE_COMMUNITY_SEND_LIMIT*0.8&&<span className={`ai-terminal-hint${over?' ai-terminal-hint--error':''}`}
      data-testid="workroom-community-bytes">{bytes.toLocaleString('ko-KR')} / {REMOTE_COMMUNITY_SEND_LIMIT.toLocaleString('ko-KR')}바이트</span>}
  </div>;
});

export function CommunityChatPanel({unread,label,visible=true}:{unread:number;label:string;visible?:boolean}){
  const [open,setOpen]=useState(false);
  const [state,setState]=useState<RemoteCommunityState|null>(null);
  const [readError,setReadError]=useState('');
  const [sendError,setSendError]=useState('');
  const [retryText,setRetryText]=useState<string|null>(null);
  const [audienceChanged,setAudienceChanged]=useState(false);
  const [roomsError,setRoomsError]=useState('');
  const [busy,setBusy]=useState(false);
  /** Messages opened with 「전체 보기」, by seq. */
  const [expanded,setExpanded]=useState<ReadonlySet<number>>(()=>new Set());
  const cursor=useRef(0);
  const flight=useRef(false);
  const sending=useRef(false);
  const audience=useRef<CommunityAudience|null>(null);
  const audienceRevision=useRef(0);
  const pending=useRef<(PendingSend&{audience:CommunityAudience})|null>(null);
  const visibleRef=useRef(visible);visibleRef.current=visible;
  // 한글 조합 중에는 목록을 갈아끼우지 않는다 — 커서 아래에서 화면이 바뀌는 것 자체가 방해다.
  const composing=useRef(false);
  const onComposing=useCallback((active:boolean)=>{composing.current=active;},[]);
  const apply=useCallback((next:ReturnType<typeof communityReply>)=>{
    const same=sameAudience(audience.current,next.audience);
    if(!same){
      audienceRevision.current++;
      setExpanded(new Set());
    }
    audience.current=next.audience;
    cursor.current=same?Math.max(cursor.current,next.state.nextSeq):next.state.nextSeq;
    setState(prior=>({...next.state,messages:same&&prior
      ?mergeRemoteCommunityMessages(prior.messages,next.state.messages,LOCAL_COMMUNITY_MESSAGE_LIMIT)
      :next.state.messages}));
  },[]);

  const read=useCallback(async()=>{
    if(!visibleRef.current||document.hidden||flight.current||composing.current)return;
    flight.current=true;
    const revision=audienceRevision.current;
    try{
      const binding=audience.current?.sendBinding;
      const result=await manageAgentDialogue('community-read',{
        ...(cursor.current?{afterSeq:cursor.current}:{}),...(binding?{sendBinding:binding}:{}),
      });
      if(!visibleRef.current||document.hidden||revision!==audienceRevision.current)return;
      apply(communityReply(result));
      setReadError('');
    }catch(readError){if(visibleRef.current&&!document.hidden)setReadError(readError instanceof Error?readError.message:'커뮤니티 메시지를 받지 못했습니다.');}
    finally{flight.current=false;}
  },[apply]);

  // 펼친 동안에만 돈다. 접으면 타이머가 사라지고 커서는 유지되므로 다시 펼칠 때 이어 읽는다.
  useEffect(()=>{
    if(!open||!visible)return;
    void read();
    const timer=setInterval(()=>{void read();},POLL_MS);
    const onVisibility=()=>{if(!document.hidden)void read();};
    document.addEventListener('visibilitychange',onVisibility);
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',onVisibility);};
  },[open,visible,read]);

  const send=useCallback(async(text:string):Promise<boolean>=>{
    const current=audience.current;
    if(!text||sending.current||!current)return false;
    if(pending.current?.text===text&&!sameAudience(pending.current.audience,current)){
      setAudienceChanged(true);
      setSendError('앞선 요청의 대화 연결이 바뀌었습니다. 현재 방에 새로 보내려면 먼저 글을 확인하세요.');
      return false;
    }
    const id=sendIdFor(pending.current,text,()=>crypto.randomUUID());
    const attempt={id,text,audience:current};
    pending.current=attempt;
    sending.current=true;
    setBusy(true);setSendError('');setAudienceChanged(false);
    try{
      const result=await manageAgentDialogue('community-send',{
        text,afterSeq:cursor.current,requestId:id,...(current.sendBinding?{sendBinding:current.sendBinding}:{}),
      });
      const next=communityReply(result);
      if(!sameAudience(attempt.audience,next.audience))throw Error('원래 대화의 전송 결과를 확인하지 못했습니다.');
      if(sameAudience(audience.current,attempt.audience))apply(next);
      pending.current=null;setRetryText(null);
      return true;
    }catch(sendError){
      setRetryText(text);
      const message=sendError instanceof Error?sendError.message:'아젠투지 대화의 전송 응답을 받지 못했습니다.';
      setSendError(`${message} 같은 연결에서 다시 누르면 원래 요청 ID를 사용합니다.`);
      return false;
    }
    finally{sending.current=false;setBusy(false);}
  },[apply]);

  const startNewSend=()=>{
    pending.current=null;
    setRetryText(null);setAudienceChanged(false);setSendError('');
  };
  const error=sendError||readError;
  const waiting=unread>0?`읽지 않음 ${unread}개`:null;
  return <div className="ai-terminal-community" data-testid="workroom-community">
    <button type="button" className="ai-terminal-btn ai-terminal-community-toggle" data-testid="workroom-community-toggle"
      aria-expanded={open} onClick={()=>{composing.current=false;setOpen(value=>!value);}}>
      <Users size={13}/>아젠투지 대화 · {label}{waiting?` · ${waiting}`:''}
    </button>
    {/* The same chat as the 「아젠투지 대화」 window's 전체방, which also keeps each device's own room. */}
    <button type="button" className="ai-terminal-btn" data-testid="workroom-community-rooms" title="전체방과 기기별 방을 한 창에서 봅니다"
      onClick={()=>{setRoomsError('');void openAgentstozRoomsWindow('all').catch(e=>setRoomsError(`「아젠투지 대화」 창을 열지 못했습니다. ${e instanceof Error?e.message:String(e)}`));}}>방으로 보기</button>
    {roomsError&&<span className="ai-terminal-hint ai-terminal-hint--error" role="alert" data-testid="workroom-community-rooms-error">{roomsError}</span>}
    {!open&&!!waiting&&<span className="ai-terminal-hint" data-testid="workroom-community-unread">눌러서 읽고 답할 수 있습니다.</span>}
    <div className="ai-terminal-community-body" hidden={!open||!visible}>
      {open&&<>
        {error&&<p className="ai-terminal-hint ai-terminal-hint--error" role="alert" data-testid="workroom-community-error">{error}{' '}
          {audienceChanged&&<button type="button" className="ai-terminal-btn" data-testid="workroom-community-new-send" onClick={startNewSend}>이 방에서 새 전송 준비</button>}</p>}
        {!state&&!error&&<p className="ai-terminal-hint" data-testid="workroom-community-loading">아젠투지 대화를 받고 있습니다…</p>}
        {state&&!state.inside&&<p className="ai-terminal-hint" data-testid="workroom-community-outside">이 기기가 커뮤니티에 입장하지 않았습니다. 「커뮤니티 입장·승인」(아젠투지 설정 옆)에서 입장하세요.</p>}
        {state?.inside&&<>
          <div className="ai-terminal-community-log" data-testid="workroom-community-log">
            {state.messages.length===0
              ?<p className="ai-terminal-hint">아직 받은 대화가 없습니다. 입장 전에 지나간 대화는 보이지 않습니다.</p>
              :state.messages.map(message=>{
                const {preview,folded}=communityMessagePreview(message.text),whole=!folded||expanded.has(message.seq),label=COMMUNITY_KIND_LABEL[message.kind];
                return <div key={message.seq} className={`ai-terminal-community-row${message.self?' ai-terminal-community-row--mine':''}`}>
                  <span className="ai-terminal-community-from">{message.self?'이 기기':message.from}{label&&<span className="ai-terminal-community-kind">{label}</span>}</span>
                  <span className="ai-terminal-community-text">{whole?message.text:preview}{whole&&message.truncated?' …':''}</span>
                  {folded&&<button type="button" className="ai-terminal-community-more" aria-expanded={whole} data-testid="workroom-community-more"
                    onClick={()=>setExpanded(prior=>{const next=new Set(prior);if(!next.delete(message.seq))next.add(message.seq);return next;})}>{whole?'접기':'전체 보기'}</button>}
                </div>;})}
          </div>
        </>}
      </>}
      <div hidden={!state?.inside}>
        <CommunityCompose busy={busy} retryText={retryText} onSend={send} onComposing={onComposing}/>
      </div>
    </div>
  </div>;
}
