import {OPS_STATE_LABELS,type OpsRequestState} from './opsRequestProtocol';
import {opsSentPhase,type OpsSentRequest} from './opsSentLedgerModel';

/**
 * One status ladder for a request the person sent (휴대폰 진행 단계·알림, 2026-12-17): 기록됨 → Mac이 받음 → 작업 중 →
 * 사람 필요 → 끝남, or 결과 모름 instead of 끝남. The Mac's 「아젠투지 대화」 window, the phone's device rooms and the phone's
 * 아젠투지봇 chat all draw it from here, so the words are the same everywhere. Browser-safe and pure; no reads.
 *
 * It reads only what each surface already has — no DTO key was added for it (REMOTE_CONTROL_PROTOCOL_VERSION unchanged).
 * The Mac knows the ledger times (written, received, last change). The phone keeps the time it first saw each step
 * (`observeLadder`), so a phone step's time is when this phone saw it, never a guessed Mac time. A step nobody saw has no time.
 */
export type LadderStep='recorded'|'received'|'working'|'needs-person'|'finished'|'unknown';
export const LADDER_STEPS:readonly LadderStep[]=['recorded','received','working','needs-person','finished','unknown'];
/** The receiver defaults to 「Mac」 (bots run on the connected Mac); a device room names its device. */
export function ladderLabel(step:LadderStep,receiver='Mac'):string{
  switch(step){
    case 'recorded':return '기록됨';
    case 'received':return `${receiver}${receiverParticle(receiver)} 받음`;
    case 'working':return '작업 중';
    case 'needs-person':return '사람 필요';
    case 'finished':return '끝남';
    case 'unknown':return '결과 모름';
  }
}
/** 「이」 after a final consonant (and after a Latin name such as Mac), 「가」 after a vowel. */
function receiverParticle(name:string):string{
  const code=name.trim().slice(-1).charCodeAt(0)-0xac00;
  if(code<0||code>11171)return '이';
  return code%28?'이':'가';
}
const RANK:Record<LadderStep,number>={recorded:0,received:1,working:2,'needs-person':3,finished:4,unknown:4};

export type LadderTimes=Partial<Record<LadderStep,number>>;
export interface LadderTrack {step:LadderStep;at:LadderTimes}
const isTime=(value:unknown):value is number=>Number.isSafeInteger(value)&&(value as number)>=0;

/**
 * The next track: `known` times (what a ledger wrote) win; otherwise a step keeps the first time it was seen, and the current
 * step gets `at` when it has none. A step that moves back (answered → 작업 중 again) keeps its first time.
 */
export function advanceLadder(prior:LadderTrack|null,step:LadderStep,at:number,known:LadderTimes={}):LadderTrack{
  const times:LadderTimes={...(prior?.at??{})};
  for(const key of LADDER_STEPS){const value=known[key];if(isTime(value))times[key]=value;}
  if(!isTime(times[step])&&isTime(at))times[step]=at;
  return {step,at:times};
}

export type LadderRowState='done'|'current'|'todo';
export interface LadderRow {step:LadderStep;label:string;state:LadderRowState;at:number|null}
/**
 * The rows to draw. 사람 필요 appears only when it happened or is happening; 결과 모름 takes the place of 끝남.
 * A step below the current one counts as passed even without a time (the surface did not see it happen).
 */
export function ladderRows(track:LadderTrack,receiver='Mac'):LadderRow[]{
  const current=track.step,rank=RANK[current];
  const steps:LadderStep[]=['recorded','received','working'];
  if(current==='needs-person'||isTime(track.at['needs-person']))steps.push('needs-person');
  steps.push(current==='unknown'?'unknown':'finished');
  return steps.map(step=>{
    const state:LadderRowState=step===current?'current':RANK[step]<rank||step==='needs-person'&&isTime(track.at[step])?'done':'todo';
    return {step,label:ladderLabel(step,receiver),state,at:state==='todo'?null:track.at[step]??null};
  });
}

/** An OPS receipt's state on the ladder. */
export function ladderStepFromOps(state:OpsRequestState):LadderStep{
  switch(state){
    case 'queued':case 'starting':return 'received';
    case 'running':return 'working';
    case 'needs-attention':return 'needs-person';
    case 'completed':case 'failed':return 'finished';
    case 'unknown':return 'unknown';
  }
}

/**
 * A sent row of the Mac's ledger (src/opsSentLedgerModel.ts): written at `createdAt`, received when the receiver's receipt
 * was created, the current step at the receipt's last change. A send whose outcome is open is 결과 모름; a refused or
 * never-sent row stays at 기록됨 (its status line says why).
 */
export function ladderFromOpsRequest(row:OpsSentRequest):LadderTrack{
  const r=row.receipt;
  if(r){
    const step=ladderStepFromOps(r.state);
    const known:LadderTimes={recorded:row.createdAt,received:r.createdAt};
    if(step!=='received')known[step]=r.updatedAt;
    return advanceLadder(null,step,r.updatedAt,known);
  }
  const phase=opsSentPhase(row);
  if(phase==='unknown')return advanceLadder(null,'unknown',row.failure?.at??row.updatedAt,{recorded:row.createdAt});
  return advanceLadder(null,'recorded',row.createdAt,{recorded:row.createdAt});
}

/**
 * A phone room task's `label` (the Mac's `requestView` label, src/agentstozRoomsTimeline.ts) on the ladder. The label starts
 * with the receipt state's words (OPS_STATE_LABELS) or names a send phase; anything else stays at 기록됨.
 */
export function ladderStepFromRoomTaskLabel(label:string):LadderStep{
  const text=label.trim();
  // 「접수 · 대기」 itself holds the separator, so match whole words at the start (an agent name may follow).
  for(const [state,words] of Object.entries(OPS_STATE_LABELS))
    if(text===words||text.startsWith(words+' · '))return ladderStepFromOps(state as OpsRequestState);
  if(label.startsWith('접수 미확정'))return 'unknown';
  return 'recorded';
}

/** A bot conversation's state (src/mobileBotChatProtocol.ts) on the ladder; the Mac holds the message once it answers. */
export type LadderBotState='starting'|'running'|'needs-answer'|'completed'|'failed'|'unknown'|'closed';
export function ladderStepFromBot(state:LadderBotState):LadderStep{
  switch(state){
    case 'starting':return 'received';
    case 'running':return 'working';
    case 'needs-answer':return 'needs-person';
    case 'completed':case 'failed':case 'closed':return 'finished';
    case 'unknown':return 'unknown';
  }
}

/** Steps the phone saw, per request, in this browser's storage. Bounded; a damaged value reads as nothing seen. */
export const LADDER_TRACK_LIMIT=48;
type Store=Pick<Storage,'getItem'|'setItem'>;
export function readLadderTracks(storage:Store,key:string):Record<string,LadderTrack>{
  try{
    const value=JSON.parse(storage.getItem(key)??'{}');
    if(!value||typeof value!=='object'||Array.isArray(value))return {};
    const out:Record<string,LadderTrack>={};
    for(const [id,track] of Object.entries(value).slice(-LADDER_TRACK_LIMIT)){
      const t=track as LadderTrack;
      if(!t||!LADDER_STEPS.includes(t.step)||!t.at||typeof t.at!=='object')continue;
      const at:LadderTimes={};
      for(const step of LADDER_STEPS)if(isTime((t.at as LadderTimes)[step]))at[step]=(t.at as LadderTimes)[step];
      out[id]={step:t.step,at};
    }
    return out;
  }catch{return {};}
}
/** Records what the phone sees now and answers the whole map. A failed write keeps this page's map. */
export function observeLadder(storage:Store,key:string,seen:readonly {id:string;step:LadderStep;known?:LadderTimes}[],now:number):Record<string,LadderTrack>{
  const tracks=readLadderTracks(storage,key);
  let changed=false;
  for(const {id,step,known} of seen){
    const prior=tracks[id]??null,next=advanceLadder(prior,step,now,known);
    // Seen at any step, it was recorded by then: the phone's first sight is the recorded time it can vouch for.
    if(!isTime(next.at.recorded))next.at.recorded=now;
    if(JSON.stringify(prior)!==JSON.stringify(next)){delete tracks[id];tracks[id]=next;changed=true;}
  }
  const ids=Object.keys(tracks);
  for(const id of ids.slice(0,Math.max(0,ids.length-LADDER_TRACK_LIMIT))){delete tracks[id];changed=true;}
  if(changed)try{storage.setItem(key,JSON.stringify(tracks));}catch{/* This page still shows them. */}
  return tracks;
}

/**
 * The alert decision for requests the person asked to be told about (pure, like stepWeeklyUsageAlerts). A watch is
 * registered right after the send, so its first observation counts as a move from 기록됨. 끝남 is told once; 사람 필요 is
 * told each time the request comes back to it, at most LADDER_NEEDS_ALERTS times. 결과 모름 is never 「끝남」 and tells
 * nothing. A step observed more than LADDER_ALERT_STALE_MS after it happened moves the memory without telling. A watch ends
 * after 끝남 or 결과 모름, or LADDER_WATCH_MS after it was registered.
 */
export type LadderAlertKind='needs-person'|'finished';
export interface LadderWatchMemory {since:number;last:LadderStep|null;needs:number}
export type LadderAlertMemory=Record<string,LadderWatchMemory>;
export interface LadderAlert {id:string;kind:LadderAlertKind;at:number;count:number}
export const LADDER_NEEDS_ALERTS=3;
export const LADDER_ALERT_STALE_MS=2*3600_000;
export const LADDER_WATCH_MS=24*3600_000;
export const LADDER_WATCH_LIMIT=32;
export function stepRequestLadderAlerts(memory:LadderAlertMemory,observations:readonly {id:string;step:LadderStep;at:number}[],now:number):{memory:LadderAlertMemory;alerts:LadderAlert[]}{
  const next:LadderAlertMemory={};
  for(const [id,watch] of Object.entries(memory))if(now-watch.since<LADDER_WATCH_MS)next[id]={...watch};
  const alerts:LadderAlert[]=[];
  for(const {id,step,at} of observations){
    const watch=next[id];
    if(!watch||watch.last===step)continue;
    const fresh=now-at<=LADDER_ALERT_STALE_MS;
    if(step==='needs-person'){
      if(fresh&&watch.needs<LADDER_NEEDS_ALERTS)alerts.push({id,kind:'needs-person',at,count:watch.needs+1});
      watch.needs++;
    }
    if(step==='finished'&&fresh)alerts.push({id,kind:'finished',at,count:watch.needs});
    watch.last=step;
    if(step==='finished'||step==='unknown')delete next[id];
  }
  return {memory:next,alerts};
}
/** Registers a watch (an existing one keeps its memory). The oldest go first past LADDER_WATCH_LIMIT. */
export function watchRequestLadder(memory:LadderAlertMemory,id:string,now:number):LadderAlertMemory{
  if(memory[id])return memory;
  const entries=Object.entries(memory).sort((a,b)=>a[1].since-b[1].since).slice(-(LADDER_WATCH_LIMIT-1));
  return {...Object.fromEntries(entries),[id]:{since:now,last:null,needs:0}};
}
