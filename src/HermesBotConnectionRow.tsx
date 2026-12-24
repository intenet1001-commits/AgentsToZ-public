import React,{useCallback,useEffect,useRef,useState} from 'react';
import {GROK_BOT_RECHECK,grokBotCalledSince,grokBotCallSeenSince,grokBotRecheckStalled,repeatGrokBotCheck} from './GrokBotConnectionRow';
import type {HermesBotStatus,HermesBotsStatus} from './hermesBotConnection';

type Request=(path:string,body?:unknown,signal?:AbortSignal)=>Promise<any>;
const button='min-h-11 rounded-xl border border-[var(--line)] px-4 py-2 text-sm disabled:opacity-50';
const READ_FAILED='Hermes 봇 연결 상태를 읽지 못했습니다. 잠시 뒤 다시 확인하세요.';
const readable=(error:unknown,fallback:string)=>{const message=error instanceof Error?error.message:'';return /[가-힣]/.test(message)?message:fallback;};
const when=(at:string)=>{const date=new Date(at);return Number.isNaN(date.getTime())?'':date.toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});};

/** The bot's button: connect before a copy; after one, check until a call newer than that copy shows (as Grok Bot's line). */
export function hermesBotButton(bot:HermesBotStatus,connectedAt:number|null):{checking:boolean;label:string}{
 const checking=connectedAt!==null&&!grokBotCalledSince(bot,connectedAt);
 return {checking,label:checking?'연결 확인':bot.state==='verified'?'다시 연결':'이 봇에 연결'};
}

/** A failed call newer than any success, as its own line; it never undoes 「확인됨」. */
export function hermesBotFailureLine(bot:HermesBotStatus):string|null{
 const failure=bot.lastFailure;if(!failure)return null;
 return ['마지막 호출은 실패했습니다',failure.tool,when(failure.at)].filter(Boolean).join(' · ')+' · 봇의 답에서 오류를 확인하세요.';
}

/**
 * Hermes 봇 in 「AI 연결 (MCP)」 (src/hermesBotConnection.ts): one line per Hermes profile of this device. The button registers
 * AgentsToZ for that bot only through Hermes' CLI, copies one message and brings omher (or Hermes) forward. 「확인됨」 comes only
 * from the bot's own call, so after a copy the line re-reads for a while on its own (Grok Bot's bounded re-check).
 */
export function HermesBotConnectionRow({request}:{request:Request}){
 const [status,setStatus]=useState<HermesBotsStatus|null>(null),[problem,setProblem]=useState('');
 const alive=useRef(true);useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const read=useCallback(async(signal?:AbortSignal):Promise<HermesBotsStatus|null>=>{
  try{const r=await request('hermes-bots',undefined,signal);const next:HermesBotsStatus|null=r.hermesBots??null;if(alive.current){setStatus(next);setProblem(next?'':READ_FAILED);}return next;}
  catch(e){if(alive.current)setProblem(readable(e,READ_FAILED));return null;}
 },[request]);
 useEffect(()=>{const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15_000);void read(controller.signal);return()=>{clearTimeout(timer);controller.abort();};},[read]);
 const [busy,setBusy]=useState(false);
 return <div className="mt-2 rounded-lg border border-[var(--line)] p-2" data-testid="control-profile-hermes-bots">
  <div className="flex flex-wrap items-center justify-between gap-2">
   <p className="text-sm font-medium">Hermes 봇</p>
   <button type="button" className={button} data-testid="control-profile-hermes-bots-refresh" disabled={busy} onClick={()=>void read()}>상태 새로고침</button>
  </div>
  <p className="mt-1 text-xs leading-5 text-[var(--ink-3)]">봇마다 따로 연결합니다. 버튼은 그 봇에만 아젠투지 MCP를 등록하고, 그 봇의 스레드에 붙여 넣을 글을 복사합니다. 스레드에서 프로젝트 이름 없이 부르면 그 스레드의 작업 폴더나 연결된 토픽으로 프로젝트를 고릅니다.</p>
  {status?.message&&<p className="mt-1 break-words text-xs" data-testid="control-profile-hermes-bots-message">{status.message}</p>}
  {!status&&!problem&&<p className="mt-1 text-xs">확인 중…</p>}
  {status?.bots.map(bot=><HermesBotLine key={bot.profile} bot={bot} request={request} read={read} busy={busy} setBusy={setBusy}/>)}
  {problem&&<p role="alert" className="mt-1 text-sm text-red-500">{problem}</p>}
 </div>;
}

function HermesBotLine({bot,request,read,busy,setBusy}:{bot:HermesBotStatus;request:Request;read:(signal?:AbortSignal)=>Promise<HermesBotsStatus|null>;busy:boolean;setBusy:(busy:boolean)=>void}){
 const [connectedAt,setConnectedAt]=useState<number|null>(null),[result,setResult]=useState<{message:string;warning?:string}|null>(null);
 const [problem,setProblem]=useState(''),[waiting,setWaiting]=useState(false);
 const alive=useRef(true);useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const mine=(all:HermesBotsStatus|null)=>all?.bots.find(row=>row.profile===bot.profile)??null;
 // After a copy, look for this bot's call without another click; folding the section (unmount) stops it.
 useEffect(()=>{
  if(connectedAt===null)return;
  const controller=new AbortController();let last:HermesBotStatus|null=null;
  void repeatGrokBotCheck(async signal=>{last=mine(await read(signal));return !!last&&grokBotCalledSince(last,connectedAt);},{...GROK_BOT_RECHECK,signal:controller.signal})
   .then(found=>{if(alive.current&&grokBotRecheckStalled({found,stopped:controller.signal.aborted,last}))setWaiting(true);});
  return()=>controller.abort();
 },[connectedAt,read]);
 const {checking,label}=hermesBotButton(bot,connectedAt);
 const confirmed=connectedAt!==null&&!checking;
 useEffect(()=>{if(confirmed){setWaiting(false);setResult({message:'이 봇의 새 호출을 확인했습니다. 연결이 끝났습니다.'});}},[confirmed]);
 const connect=async()=>{
  if(busy)return;const startedAt=Date.now();setBusy(true);setResult(null);setProblem('');
  try{const r=await request('hermes-bots',{action:'connect',profile:bot.profile});if(alive.current){setResult({message:r.message,...(r.warning?{warning:r.warning}:{})});setWaiting(false);setConnectedAt(startedAt);}void read();}
  catch(e){if(alive.current)setProblem(readable(e,'Hermes 봇 연결을 준비하지 못했습니다.'));}
  finally{if(alive.current)setBusy(false);}
 };
 const check=async()=>{
  if(busy)return;setBusy(true);setProblem('');
  try{const next=mine(await read());if(alive.current)setWaiting(connectedAt!==null&&next!==null&&!grokBotCalledSince(next,connectedAt));}
  finally{if(alive.current)setBusy(false);}
 };
 const failure=hermesBotFailureLine(bot);
 const line=bot.state==='verified'&&bot.lastCall?`${bot.message} · ${when(bot.lastCall.at)}`:bot.message;
 const name=bot.displayName?`${bot.displayName} (${bot.profile})`:bot.profile;
 return <div className="mt-2 border-t border-[var(--line)] pt-2" data-testid={`control-profile-hermes-bot-${bot.profile}`}>
  <div className="flex flex-wrap items-center justify-between gap-3">
   <div className="min-w-0 flex-1 basis-44">
    <p className="break-words text-sm">{name}</p>
    <p className="break-words text-xs" data-testid="control-profile-hermes-bot-status">{line}</p>
   </div>
   <button type="button" className={button} data-testid="control-profile-hermes-bot-button" disabled={busy||(!checking&&!bot.canConnect)} onClick={()=>void(checking?check():connect())}>{label}</button>
  </div>
  {failure&&<p className="mt-1 text-xs text-red-500" data-testid="control-profile-hermes-bot-failure">{failure}</p>}
  {result&&<p role="status" className="mt-2 text-sm">{result.message}</p>}
  {result?.warning&&<p role="alert" className="mt-1 text-sm text-red-500">{result.warning}</p>}
  {checking&&waiting&&!grokBotCallSeenSince(bot,connectedAt)&&<p role="status" className="mt-1 text-sm" data-testid="control-profile-hermes-bot-waiting">아직 새 호출이 없습니다. 그 봇의 스레드에 붙여 넣어 보낸 뒤 「연결 확인」을 누르세요.</p>}
  {checking&&waiting&&<button type="button" className={button+' mt-2'} data-testid="control-profile-hermes-bot-copy-again" disabled={busy||!bot.canConnect} onClick={()=>void connect()}>연결 글 다시 복사</button>}
  {problem&&<p role="alert" className="mt-1 text-sm text-red-500">{problem}</p>}
 </div>;
}
