/** Local, in-memory contract for the delegated phone prototype. Nothing here opens a system dialer. */
export interface PhoneDraft {name:string;number:string;purpose:string;numberHint?:string}
export type PhonePlan=Readonly<Pick<PhoneDraft,'name'|'number'|'purpose'>>;
export type PhonePhase='review'|'dial-requested'|'awaiting-connection'|'starting-ai'|'ai'|'taking-over'|'handoff-unconfirmed'|'human'|'ending'|'ended'|'failed'|'unknown';
export interface PhoneCaption {speaker:'peer'|'ai';text:string;final:boolean}
export interface PhoneState {phase:PhonePhase;plan?:PhonePlan;captions:readonly PhoneCaption[];notice:string;steering:string;outcome?:string}

const numberPattern=/(?<![\d+])(?:\+?\d[\d ().-]{6,32}\d)(?!\d)/g;
export function normalizePhoneNumber(value:string):string|null{
  if(!/^[+\d ()-]{8,35}$/.test(value))return null;
  const number=value.replace(/[ ()-]/g,'');
  // Ordinary subscriber numbers only: no extensions, service codes or dial-control characters.
  return /^(?:\+[1-9]\d{7,14}|0\d{8,10})$/.test(number)?number:null;
}
const plain=(value:string,max:number)=>value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,max);
export function validatePhoneDraft(draft:PhoneDraft,channel?:'kakao'):PhonePlan|null{
  const name=plain(draft.name,80),purpose=plain(draft.purpose,400);
  const number=channel==='kakao'&&draft.number===''?'':normalizePhoneNumber(draft.number.trim());
  return name&&purpose&&number!==null?Object.freeze({name,purpose,number}):null;
}

/** Conservative draft routing. It never resolves a contact or sends the text to a provider. */
export function delegatedPhoneDraft(text:string):PhoneDraft|null{
  const request=text.trim();
  const explicit=/^(?:(?:아젠투지|AgentsToZ)[,\s:]+)?(?:대신\s*전화|\/call(?:\s|$))/i.test(request);
  const addressed=/^(?:아젠투지|AgentsToZ)[,\s:]+/i.test(request);
  if(!explicit&&!(addressed&&/전화(?:를)?\s*(?:해서|해\s*서|걸어서|해\s*줘|해\s*주세요|걸어\s*줘|해\s*달라)/.test(request)))return null;
  if(/(?:전화.{0,12}(?:하지\s*마|걸지\s*마)|발신.{0,8}금지)/.test(request))return null;
  const candidates=[...request.matchAll(numberPattern)].map(match=>match[0]);
  const number=candidates.length===1?normalizePhoneNumber(candidates[0]!)??'':'';
  const content=request.replace(numberPattern,' ').replace(/^(?:아젠투지|AgentsToZ)[,\s:]+/i,'');
  const recipient=content.match(/^(.{1,72}?)(?:에게|에)\s*(?:대신\s*)?전화/);
  const purpose=content.match(/전화(?:를)?\s*(?:해서|해\s*서|걸어서)\s*(.+)$/)?.[1]??content.replace(/^(?:대신\s*전화|\/call)\s*[:：]?\s*/i,'');
  return {name:plain(recipient?.[1]??'',80),number,purpose:plain(purpose,400),numberHint:candidates.length>1?'번호가 여러 개 있습니다. 사용할 번호 하나를 입력하세요.':!number?'받는 사람의 전화번호를 직접 입력하세요.':undefined};
}

export const PHONE_AI_INTRO='안녕하세요. 저는 요청자를 대신해 전화한 AI 아젠투지입니다.';
/** Connection and route proof must come from the line adapter; an OS URL-open receipt is neither. */
export interface PhoneLine {
  /** False means the attempt is confirmed over. Uncertain status must reject. */
  connected(signal:AbortSignal):Promise<boolean>;
  /**
   * `not-visible`: the line merely stopped showing the call — while a person held it (it may have moved to the iPhone
   * handset) or before the connection was confirmed (declined, unanswered, or an audio-route switch). Never proof of an end.
   */
  onEnded(listener:(kind?:'not-visible')=>void):()=>void;
  giveToHuman(signal:AbortSignal):Promise<boolean>;
  end(signal:AbortSignal):Promise<boolean>;
  /** Optional line status read: true while the line still shows a call, false when it shows none. Reject when unsure. */
  callActive?(signal:AbortSignal):Promise<boolean>;
}
export interface PhoneRelay {
  ready:Promise<void>;
  /** Synchronous media fence: detach capture, stop and discard queued output, and retire provider callbacks. */
  stop():void;
  steer(text:string):void;
}
export class PhoneDialRefused extends Error {}
/** A bounded operation ran out of time (as opposed to being cancelled). */
export class PhoneOperationTimeout extends Error {}
export const PHONE_NO_CONNECTION_FAILED='5분 안에 상대방 연결을 확인하지 못했습니다. 전화 앱에도 통화가 없습니다. 자동으로 다시 걸지 않습니다.';
export const PHONE_NO_CONNECTION_UNKNOWN='5분 안에 상대방 연결을 확인하지 못했습니다. 전화 앱에서 통화 상태를 확인하세요. 자동으로 다시 걸지 않습니다.';
export const PHONE_CALL_NOT_VISIBLE='전화 앱에서 통화가 보이지 않습니다. 통화가 끝났거나 iPhone으로 옮겨졌을 수 있습니다. 전화 앱에서 확인하세요.';
export const PHONE_NO_ANSWER='상대가 받지 않아 발신을 끝냈습니다. 자동으로 다시 걸지 않습니다.';
/** The line showed the call and then repeatedly showed none before the operator confirmed the connection (`unknown`). */
export const PHONE_NOT_VISIBLE_BEFORE_CONSENT='연결·동의 확인 전에 전화 앱에서 통화가 보이지 않습니다. 상대가 받지 않았거나 거절했을 수 있고, 통화가 iPhone으로 옮겨졌을 수도 있습니다. 전화 앱에서 확인하세요. 자동으로 다시 걸지 않습니다.';
/** A line adapter returned `connected:false` (confirmed over before the connection) without naming why. */
/** The operator ended while the dial request was still running: the Phone app may already have it. */
export const PHONE_DIAL_CANCELLED='발신 요청을 취소했습니다. 발신이 이미 전화 앱에 전달됐을 수 있으니 전화 앱에서 확인하세요. 자동으로 다시 걸지 않습니다.';
export const PHONE_NOT_CONNECTED='상대방 연결을 확인하지 못했습니다. 자동으로 다시 걸지 않습니다.';
export interface PhoneDriver {
  /** Recheck the signal immediately before requesting a dial. Never retry an uncertain request. */
  dial(plan:PhonePlan,signal:AbortSignal):Promise<PhoneLine>;
  /** Announce the fixed AI introduction on the verified line before opening the conversation. */
  relay(line:PhoneLine,purpose:string,signal:AbortSignal,events:{caption(line:PhoneCaption):void;failed(reason?:string):void;notice?(text?:string):void}):PhoneRelay;
}
const MAX_CAPTIONS=24;
const AI_ACTIVE_NOTICE='아젠투지가 대신 통화 중입니다.';
const OP_TIMEOUT=30_000;
const CALL_TIMEOUT=5*60_000;
export class DelegatedPhone {
  private state:PhoneState={phase:'review',captions:[],notice:'',steering:''};
  private listeners=new Set<()=>void>();
  private lifetime:AbortController|null=null;
  private ai:AbortController|null=null;
  private handoff:AbortController|null=null;
  private line:PhoneLine|null=null;
  private relay:PhoneRelay|null=null;
  private offEnded:(()=>void)|null=null;
  private limit:ReturnType<typeof setTimeout>|undefined;
  private inFlight=false;
  private audioStopFailed=false;
  constructor(
    private readonly driver:PhoneDriver,
    private readonly aiLimitMs=CALL_TIMEOUT,
    private readonly operationTimeoutMs=OP_TIMEOUT,
    private readonly connection?:{timeoutMs:number;notice:string;channel?:'kakao';
      /** Shown while `dial` runs, which may include pre-dial checks (for example the Gemini Live probe). */
      dialNotice?:string},
  ){}
  snapshot=()=>this.state;
  subscribe=(fn:()=>void)=>{this.listeners.add(fn);return()=>{this.listeners.delete(fn);};};
  private update(patch:Partial<PhoneState>){this.state={...this.state,...patch};for(const fn of this.listeners)fn();}
  private live(signal:AbortSignal){return this.lifetime?.signal===signal&&!signal.aborted;}
  private caption(caption:PhoneCaption){
    const text=plain(caption.text,300);if(!text)return;
    const next=[...this.state.captions],index=next.findLastIndex(x=>x.speaker===caption.speaker&&!x.final);
    const item={speaker:caption.speaker,text,final:caption.final};
    if(index<0)next.push(item);else next[index]=item;
    this.update({captions:next.slice(-MAX_CAPTIONS)});
  }
  private haltAi(){
    // Retire the callbacks before asking the line adapter to change routes.
    const ai=this.ai;this.ai=null;ai?.abort();
    clearTimeout(this.limit);this.limit=undefined;
    const relay=this.relay;this.relay=null;
    try{relay?.stop();}catch{this.audioStopFailed=true;}
    return !this.audioStopFailed;
  }
  private retire(){
    const stopped=this.haltAi();
    this.lifetime?.abort();this.lifetime=null;
    this.handoff?.abort();this.handoff=null;
    this.offEnded?.();this.offEnded=null;clearTimeout(this.limit);this.limit=undefined;this.line=null;
    return stopped;
  }
  private closed(phase:'ended'|'failed'|'unknown',notice:string){
    // No line means nothing was dialed (a refused or failed dial request): there is no conversation to summarize.
    const dialed=!!this.line;
    if(!this.retire()){phase='unknown';notice='AI 오디오 정지를 확인하지 못했습니다. 전화 앱에서 확인하세요.';}
    const last=this.state.captions.findLast(c=>c.speaker==='peer'&&c.final)?.text;
    this.update({phase,notice,outcome:last?'상대방 마지막 확인 발언: '+last:dialed?'확정된 상대방 발언이 없습니다.':undefined});
  }
  private async bounded<T>(signal:AbortSignal,run:(op:AbortSignal)=>Promise<T>,timeoutMs=this.operationTimeoutMs):Promise<T>{
    const op=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined;
    const abort=()=>op.abort();
    signal.addEventListener('abort',abort,{once:true});
    if(signal.aborted)abort();
    try{return await new Promise<T>((resolve,reject)=>{
      if(op.signal.aborted){reject(Error('cancelled'));return;}
      op.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true});
      timer=setTimeout(()=>{reject(new PhoneOperationTimeout('timeout'));abort();},timeoutMs);
      Promise.resolve(run(op.signal)).then(resolve,reject);
    });}finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
  }
  async confirm(draft:PhoneDraft){
    const plan=validatePhoneDraft(draft,this.connection?.channel);
    if(!plan||this.state.phase!=='review'||this.inFlight)return;
    this.inFlight=true;const life=new AbortController();this.lifetime=life;
    const {signal}=life;
    this.update({phase:'dial-requested',plan,notice:this.connection?.dialNotice??'발신 요청 중…'});
    try{
      const line=await this.bounded(signal,op=>this.driver.dial(plan,op));
      if(!this.live(signal))return;
      this.line=line;
      const off=line.onEnded(kind=>{if(!this.live(signal)||this.state.phase==='ending')return;
        // Losing sight of a call a person holds does not prove the other party hung up.
        if(kind==='not-visible')this.closed('unknown',this.state.phase==='awaiting-connection'?PHONE_NOT_VISIBLE_BEFORE_CONSENT:PHONE_CALL_NOT_VISIBLE);else this.closed('ended','상대방이 통화를 종료했습니다.');});
      if(!this.live(signal)){off();return;}
      this.offEnded=off;
      this.update({phase:'awaiting-connection',notice:this.connection?.notice ?? '발신 요청을 전달했습니다. 상대방 연결을 확인하는 중…'});
      const connected=await this.bounded(signal,op=>line.connected(op),this.connection?.timeoutMs);
      if(!this.live(signal)||this.snapshot().phase!=='awaiting-connection')return;
      if(!connected){this.closed('failed',PHONE_NOT_CONNECTED);return;}
      this.update({phase:'starting-ai',notice:'상대방 연결 확인 · AI 소개 준비 중…'});
      if(!this.live(signal)||this.snapshot().phase!=='starting-ai')return;
      const minutes=Math.round(this.aiLimitMs/60_000);
      this.limit=setTimeout(()=>{if(this.live(signal))void this.takeover(true,minutes>=1?`통화 ${minutes}분 제한에 도달해 AI를 멈췄습니다.`:'통화 시간 제한에 도달해 AI를 멈췄습니다.');},this.aiLimitMs);
      const ai=new AbortController();this.ai=ai;
      const relay=this.driver.relay(line,plan.purpose,ai.signal,{
        caption:caption=>{if(this.live(signal)&&this.ai===ai&&!ai.signal.aborted)this.caption(caption);},
        failed:reason=>{if(this.live(signal)&&this.ai===ai)void this.takeover(true,reason);},
        notice:text=>{if(this.live(signal)&&this.ai===ai&&this.state.phase==='ai')this.update({notice:text??AI_ACTIVE_NOTICE});},
      });
      this.relay=relay;
      await this.bounded(ai.signal,()=>relay.ready);
      if(!this.live(signal)||this.ai!==ai)return;
      this.update({phase:'ai',notice:AI_ACTIVE_NOTICE});
    }catch(error){
      if(!this.live(signal)||['taking-over','handoff-unconfirmed','human','ending'].includes(this.state.phase))return;
      if(this.snapshot().phase==='starting-ai'){await this.takeover(true,'AI 통화 연결을 시작하지 못했습니다.');return;}
      if(error instanceof PhoneDialRefused){this.closed('failed',error.message);return;}
      if(error instanceof PhoneOperationTimeout&&this.snapshot().phase==='awaiting-connection'){
        // No answer or a decline: report it only as far as the line status proves. Never redial.
        const line=this.line;
        const active=line?.callActive?await this.bounded(signal,op=>line.callActive!(op)).catch(()=>undefined):undefined;
        if(!this.live(signal)||this.snapshot().phase!=='awaiting-connection')return;
        if(active===false)this.closed('failed',PHONE_NO_CONNECTION_FAILED);
        else this.closed('unknown',PHONE_NO_CONNECTION_UNKNOWN);
        return;
      }
      this.closed('unknown','발신 또는 연결 결과를 확인하지 못했습니다. 전화 앱에서 먼저 확인하세요. 자동으로 다시 걸지 않습니다.');
    }finally{this.inFlight=false;}
  }
  steer(value:string){
    const note=plain(value,240);if(!note||this.state.phase!=='ai'||!this.relay)return false;
    try{this.relay.steer(note);this.update({steering:note});return true;}catch{void this.takeover(true,'AI에 추가 지시를 전달하지 못해 AI를 멈췄습니다.');return false;}
  }
  async takeover(afterFailure=false,reason?:string){
    const line=this.line,signal=this.lifetime?.signal;
    if(!line||!signal||!['ai','starting-ai'].includes(this.state.phase))return;
    const stopped=this.haltAi();
    if(!stopped){this.update({phase:'handoff-unconfirmed',notice:'AI 오디오 정지를 확인하지 못했습니다. 전화 앱에서 통화 상태를 확인하세요.'});return;}
    const cause = reason ? reason+' ' : '';
    this.update({phase:'taking-over',notice:cause+'AI 듣기와 말하기를 멈추고 통화를 넘기는 중…'});
    if(!this.live(signal)||this.snapshot().phase!=='taking-over')return;
    const handoff=new AbortController();this.handoff=handoff;
    try{
      const human=await this.bounded(handoff.signal,op=>line.giveToHuman(op));
      if(!this.live(signal)||this.state.phase!=='taking-over')return;
      if(!human){this.update({phase:'handoff-unconfirmed',notice:cause+'전화 앱에서 통화 상태와 오디오 전환을 확인하세요.'});return;}
      this.update({phase:'human',notice:afterFailure?cause+'AI 음성이 중단됐습니다. 전화 앱에서 직접 이어받았습니다.':'내가 통화 중 · AI 자막과 음성은 중지됐습니다.'});
    }catch{if(this.live(signal)&&this.state.phase==='taking-over')this.update({phase:'handoff-unconfirmed',notice:cause+'전화 앱에서 통화 상태와 오디오 전환을 확인하세요.'});}
    finally{if(this.handoff===handoff)this.handoff=null;}
  }
  /** `no-answer` is the operator's report, while waiting for the connection, that the callee did not pick up. */
  async end(reason?:'no-answer'){
    const line=this.line,signal=this.lifetime?.signal;
    if(!signal||['ending','ended','failed','unknown'].includes(this.state.phase))return;
    if(reason==='no-answer'&&this.state.phase!=='awaiting-connection')return;
    // Ending before the dial request answered: there is no line to end. Say what happened, not that an end failed.
    if(!line){this.closed('unknown',PHONE_DIAL_CANCELLED);return;}
    const stopped=this.haltAi();this.update({phase:'ending',notice:'통화 종료 확인 중…'});this.handoff?.abort();
    try{
      const ended=await this.bounded(signal,op=>line.end(op));
      if(this.live(signal))this.closed(ended&&stopped?reason==='no-answer'?'failed':'ended':'unknown',
        ended&&stopped?reason==='no-answer'?PHONE_NO_ANSWER:'통화를 종료했습니다.':'통화 종료를 확인하지 못했습니다. 전화 앱에서 확인하세요.');
    }catch{if(this.live(signal))this.closed('unknown','통화 종료를 확인하지 못했습니다. 전화 앱에서 확인하세요.');}
  }
  /** Retire this pilot attempt without changing the system call. */
  detach() {
    if(this.lifetime)this.closed('unknown','AI 연결을 닫았습니다. 전화 앱에서 통화 상태를 확인하세요.');
  }
  /** Prototype window teardown. The live adapter will require its own host watchdog. */
  dispose(){
    if(!this.lifetime)return;
    // Closing the card releases only observation once human takeover has begun.
    if(['taking-over','human','handoff-unconfirmed'].includes(this.state.phase))this.retire();
    else void this.end();
  }
}
