import React,{useCallback,useEffect,useId,useRef,useState} from 'react';
import type {GrokBotConnectionStatus,GrokBotConnectionTarget} from './grokBotConnection';

type Request=(path:string,body?:unknown,signal?:AbortSignal)=>Promise<any>;
const button='min-h-11 rounded-xl border border-[var(--line)] px-4 py-2 text-sm disabled:opacity-50';
const READ_FAILED='Grok Bot 연결 상태를 읽지 못했습니다. 잠시 뒤 다시 확인하세요.';
const PROJECT_TOOLS_LABELS={
 localSessions:'등록 프로젝트·세션 조회',
 workroomFollowup:'기존 워크룸 지시·답변',
 externalFollowup:'기존 외부 앱 지시·답변',
 remoteProjects:'다른 기기 공유 프로젝트 조회',
 remoteOps:'다른 기기 OPS 요청·답변',
} satisfies Record<keyof NonNullable<GrokBotConnectionStatus['projectTools']>,string>;

const readable=(error:unknown,fallback:string)=>{const message=error instanceof Error?error.message:'';return /[가-힣]/.test(message)?message:fallback;};
const when=(at:string)=>{const date=new Date(at);return Number.isNaN(date.getTime())?'':date.toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});};

/** A failed call newer than any success, as its own line: it never undoes 「확인됨」 and never reads as «no call». */
export function grokBotFailureLine(status:GrokBotConnectionStatus|null):string|null{
 const failure=status?.lastFailure;if(!failure)return null;
 return ['마지막 호출은 실패했습니다',failure.tool,when(failure.at)].filter(Boolean).join(' · ')+' · Grok Bot의 답에서 오류를 확인하세요.';
}

/**
 * After 「Grok Bot에 연결」 the Bot's check arrives only once the person has pasted the message and allowed the command,
 * so the row re-reads on its own for a while (each read runs the launcher's `skill` once on the host — bounded here).
 */
export const GROK_BOT_RECHECK={intervalMs:5_000,forMs:180_000,readTimeoutMs:15_000} as const;

/** True when the status shows a successful call made at or after `since` — the moment 「Grok Bot에 연결」 was pressed. */
export function grokBotCalledSince(status:GrokBotConnectionStatus|null,since:number|null):boolean{
 if(since===null||status?.state!=='verified'||!status.lastCall)return false;
 const at=Date.parse(status.lastCall.at);return Number.isFinite(at)&&at>=since;
}

/**
 * True when the status shows any call at or after `since`, a failed one included. A new failure is not the check that
 * ends 「연결 확인」, but it is a call: the row then shows the failure line and never «아직 새 호출이 없습니다».
 */
export function grokBotCallSeenSince(status:GrokBotConnectionStatus|null,since:number|null):boolean{
 if(since===null||!status)return false;
 if(grokBotCalledSince(status,since))return true;
 const failed=status.lastFailure?Date.parse(status.lastFailure.at):Number.NaN;return Number.isFinite(failed)&&failed>=since;
}

/**
 * The main button. Before a copy it connects; after one it checks until a call newer than that copy shows — on a row
 * that was already 「확인됨」 too, whose old receipt says nothing about the check the person just pasted.
 */
export function grokBotButton(status:GrokBotConnectionStatus|null,connectedAt:number|null):{checking:boolean;label:string}{
 const checking=connectedAt!==null&&!grokBotCalledSince(status,connectedAt);
 return {checking,label:checking?'연결 확인':status?.state==='verified'?'다시 연결':'Grok Bot에 연결'};
}

/**
 * What the row adds under its line while it checks. `stalled` means a check found no successful call since the connect —
 * the person's 「연결 확인」, or the end of the bounded automatic re-read. Then the row offers 「연결 글 다시 복사」, so a Bot
 * that never calls back never leaves it with no way to copy the message again (2026-11-09: before, only folding the section
 * — or closing 아젠투지 설정 when the AI list could not be read — did). 「확인됨」 and its old call stay as they are.
 * The «no new call» hint shows only when no call of any kind arrived: a new failure has its own line.
 */
export function grokBotCheckingExtras(status:GrokBotConnectionStatus|null,connectedAt:number|null,stalled:boolean):{hint:boolean;copyAgain:boolean}{
 const {checking}=grokBotButton(status,connectedAt);
 return {hint:checking&&stalled&&!grokBotCallSeenSince(status,connectedAt),copyAgain:checking&&stalled};
}

/**
 * Whether the bounded automatic re-read ends as a check that found nothing: it ran to its limit (a fold, an unmount or a new
 * copy stops it — no check), saw no new success, and its last read answered. A last read that failed knows nothing new: like
 * a failed 「연결 확인」, it never makes the row say «아직 새 호출이 없습니다» (the read problem asks for 「연결 확인」 instead).
 */
export function grokBotRecheckStalled({found,stopped,last}:{found:boolean;stopped:boolean;last:GrokBotConnectionStatus|null}):boolean{
 return !found&&!stopped&&last!==null;
}

const pause=(ms:number,signal:AbortSignal)=>new Promise<void>(resolve=>{
 const done=()=>{clearTimeout(timer);signal.removeEventListener('abort',done);resolve();};
 const timer=setTimeout(done,ms);signal.addEventListener('abort',done,{once:true});
});

/**
 * Runs `step` every `intervalMs` until it answers true, `forMs` has passed or `signal` aborts (the row went away).
 * Each step gets its own deadline; a step that throws is one round, and the next round reads again.
 */
export async function repeatGrokBotCheck(step:(signal:AbortSignal)=>Promise<boolean>,options:{
 intervalMs:number;forMs:number;readTimeoutMs:number;signal:AbortSignal;
 sleep?:(ms:number,signal:AbortSignal)=>Promise<void>;now?:()=>number;}):Promise<boolean>{
 const {intervalMs,forMs,readTimeoutMs,signal,sleep=pause,now=Date.now}=options,start=now();
 while(!signal.aborted){
  await sleep(intervalMs,signal);
  if(signal.aborted||now()-start>forMs)return false;
  const controller=new AbortController(),abort=()=>controller.abort(),timer=setTimeout(abort,readTimeoutMs);
  signal.addEventListener('abort',abort,{once:true});
  try{if(await step(controller.signal))return true;}catch{/* the next round reads again */}
  finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 }
 return false;
}

/**
 * Whether 「AI 연결 (MCP)」 draws the Grok Bot line. It is drawn when the section is open — and also when the AI-connection
 * list failed or came back empty, because then the section has nothing to fold, never opens, and the line (which does
 * not depend on that list) would vanish. While the list is still being read it waits, so the line does not mount twice.
 */
export function grokBotRowShown({open,read,count}:{open:boolean;read:'reading'|'read'|'failed';count:number}):boolean{
 return open||(read!=='reading'&&count===0);
}

/**
 * Grok Bot's line in 「AI 연결 (MCP)」: a status line, one button and the next step (src/grokBotConnection.ts).
 * The button copies the setup message and brings Grok Bot forward; after that it re-reads the status, because
 * 「확인됨」 comes only from a real call the Bot made — the copy and the open prove nothing about the connection.
 * A call counts as the new check only when it is at or after the connect (grokBotButton). When a check finds none, the
 * row offers the copy again (grokBotCheckingExtras).
 */
export function GrokBotConnectionRow({request,description}:{request:Request;description?:string}){
 const [target,setTarget]=useState<GrokBotConnectionTarget>('device');
 const targetDescriptionId=useId();
 const [busy,setBusy]=useState(false);
 return <div className="mt-2 rounded-lg border border-[var(--line)] p-2" data-testid="control-profile-grok-bot">
  <label className="mb-2 flex flex-wrap items-center gap-2 text-sm">
   Grok Bot 연결 대상
   <select className={button} aria-describedby={targetDescriptionId} value={target} disabled={busy} onChange={event=>setTarget(event.target.value==='ceo'?'ceo':'device')}>
    <option value="device">이 기기</option>
    <option value="ceo">아젠투지 CEO</option>
   </select>
  </label>
  <p id={targetDescriptionId} className="mb-2 text-xs leading-5 text-[var(--ink-3)]">
   {target==='ceo'
    ? '커뮤니티에서 일을 맡을 기기를 찾아 각 OPS를 조율합니다. 대화에서 지정한 선임 기기는 별도로 관리합니다.'
    : '이 기기의 프로젝트와 세션부터 확인합니다. 기기 이름을 지정하면 다른 OPS에도 요청할 수 있습니다.'}
  </p>
  <GrokBotTargetConnection key={target} request={request} description={description} target={target} busy={busy} setBusy={setBusy}/>
 </div>;
}

function GrokBotTargetConnection({request,description,target,busy,setBusy}:{request:Request;description?:string;target:GrokBotConnectionTarget;busy:boolean;setBusy:(busy:boolean)=>void}){
 const path=target==='ceo'?'grok-bot-ceo':'grok-bot';
 const [status,setStatus]=useState<GrokBotConnectionStatus|null>(null),[problem,setProblem]=useState(''),[connectedAt,setConnectedAt]=useState<number|null>(null);
 const [result,setResult]=useState<{message:string;warning?:string}|null>(null),[waiting,setWaiting]=useState(false);
 const alive=useRef(true);useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const read=useCallback(async(signal?:AbortSignal):Promise<GrokBotConnectionStatus|null>=>{
  try{const r=await request(path,undefined,signal);const next:GrokBotConnectionStatus|null=r.grokBot??null;if(alive.current){setStatus(next);setProblem(next?'':READ_FAILED);}return next;}
  catch(e){if(alive.current)setProblem(readable(e,READ_FAILED));return null;}
 },[request,path]);
 useEffect(()=>{const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15_000);void read(controller.signal);return()=>{clearTimeout(timer);controller.abort();};},[read]);
 // After a copy, look for the Bot's check without another click; folding the section (unmount) stops it.
 useEffect(()=>{
  if(connectedAt===null)return;
  const controller=new AbortController();let last:GrokBotConnectionStatus|null=null;
  void repeatGrokBotCheck(async signal=>grokBotCalledSince(last=await read(signal),connectedAt),{...GROK_BOT_RECHECK,signal:controller.signal})
   // The re-read is bounded: when it ends with no new success, the row offers the copy again (not when it was stopped,
   // and not when its last read failed — grokBotRecheckStalled).
   .then(found=>{if(alive.current&&grokBotRecheckStalled({found,stopped:controller.signal.aborted,last}))setWaiting(true);});
  return()=>controller.abort();
 },[connectedAt,read]);
 const {checking,label}=grokBotButton(status,connectedAt);
 const confirmed=connectedAt!==null&&!checking;
 useEffect(()=>{if(confirmed){setWaiting(false);setResult({message:target==='ceo'
  ? 'Grok Bot에서 선임 프로필의 CEO 기준을 읽었습니다. 기기별 작업 결과는 각 요청에서 확인할 수 있습니다.'
  : 'Grok Bot의 새 호출을 확인했습니다. 연결이 끝났습니다.'});}},[confirmed,target]);
 const connect=async()=>{
  if(busy)return;const startedAt=Date.now();setBusy(true);setResult(null);setProblem('');
  // A copy that fails keeps 「연결 글 다시 복사」 in reach; one that works starts a new wait from this press.
  try{const r=await request(path,{action:'connect'});if(alive.current){setResult({message:r.message,...(r.warning?{warning:r.warning}:{})});if(r.status)setStatus(r.status);setWaiting(false);setConnectedAt(startedAt);}}
  catch(e){if(alive.current)setProblem(readable(e,'Grok Bot 연결 글을 준비하지 못했습니다.'));}
  finally{if(alive.current)setBusy(false);}
 };
 const check=async()=>{
  if(busy)return;setBusy(true);setProblem('');
  try{const next=await read();if(alive.current)setWaiting(connectedAt!==null&&next!==null&&!grokBotCalledSince(next,connectedAt));}
  finally{if(alive.current)setBusy(false);}
 };
 const usable=status?.state==='ready'||status?.state==='verified';
 const failure=grokBotFailureLine(status),extras=grokBotCheckingExtras(status,connectedAt,waiting);
 const line=status?status.state==='verified'&&status.lastCall?`${status.message} · ${when(status.lastCall.at)}`:status.message:problem?'':'확인 중…';
 const refreshStatus=status?.state==='unavailable'||status?.state==='needs-update'||!!problem&&!usable;
 return <>
  <div className="flex flex-wrap items-center justify-between gap-3">
   <div className="min-w-0 flex-1 basis-44">
    {description&&<p className="mt-1 text-xs leading-5 text-[var(--ink-3)]">{description}</p>}
    <p className="break-words text-xs" data-testid="control-profile-grok-bot-status">{line}</p></div>
   <button type="button" className={button} data-testid="control-profile-grok-bot-button" disabled={busy||(!checking&&!refreshStatus&&!usable)} onClick={()=>void(checking||refreshStatus?check():connect())}>{checking?label:refreshStatus?'상태 새로고침':label}</button>
  </div>
  {status?.projectTools&&<details className="mt-2 text-xs" data-testid="control-profile-grok-bot-project-tools">
   <summary className="cursor-pointer font-medium">이 기기에서 지원하는 작업</summary>
   <dl className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 break-words">
    {(Object.keys(PROJECT_TOOLS_LABELS) as Array<keyof typeof PROJECT_TOOLS_LABELS>).map(key=><React.Fragment key={key}>
     <dt>{PROJECT_TOOLS_LABELS[key]}</dt><dd>{status.projectTools?.[key]?'지원':'미지원'}</dd>
    </React.Fragment>)}
   </dl>
   <p className="mt-2 text-[var(--ink-3)]">지시를 보내려면 대상 기기 연결과 세션 제어 권한을 확인해야 합니다.</p>
  </details>}
  {failure&&<p className="mt-1 text-xs text-red-500" data-testid="control-profile-grok-bot-failure">{failure}</p>}
  {result&&<p role="status" className="mt-2 text-sm">{result.message}</p>}
  {result?.warning&&<p role="alert" className="mt-1 text-sm text-red-500">{result.warning}</p>}
  {extras.hint&&<p role="status" className="mt-1 text-sm" data-testid="control-profile-grok-bot-waiting">아직 새 호출이 없습니다. Grok Bot의 승인 카드에서 허용한 뒤 「연결 확인」을 누르세요.</p>}
  {extras.copyAgain&&<button type="button" className={button+' mt-2'} data-testid="control-profile-grok-bot-copy-again" disabled={busy||!usable} onClick={()=>void connect()}>연결 글 다시 복사</button>}
  {problem&&<p role="alert" className="mt-1 text-sm text-red-500">{problem}</p>}
  {!result&&usable&&<p className="mt-1 text-xs">Grok Bot이 MCP 주소(URL)를 물어도 줄 주소는 없습니다 · 버튼이 복사하는 글을 붙여 넣으면 「이 컴퓨터에서 실행」으로 아젠투지를 부릅니다.</p>}
 </>;
}
