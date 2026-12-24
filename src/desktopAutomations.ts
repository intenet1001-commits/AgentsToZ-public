import type {WorkroomSchedule,WorkroomScheduleRun,WorkroomScheduleRunState} from './workroomScheduleProtocol';
import type {AgentsToZBotRoutine,BotRoutineRunState} from './agentstozBotRoutines';
import {hallAutomationNote,HALL_AUTOMATION_ID,HALL_REPORT_TITLE,hallAutomationNextAt,type HallAutomationStatus} from './automationList';
import {matchesSearchText} from './searchText';

/**
 * 자동화 · 이 Mac (docs/claude/mcp-ops.md 「자동화 한 목록」): every workroom schedule, 아젠투지봇 routine and the hall report on
 * this Mac in one desktop list — ended ones included, each row with its own reason for not running.
 *
 * - A separate desktop-only route and type. The phone's `AutomationRow` (src/automationList.ts, eleven keys) is untouched.
 * - Read only. Changes go through the existing routes (workroom schedules, the bot `routine-change` action).
 * - No prompt text: the row carries the title the person gave, the host's reason and ids the existing routes need.
 */
export const DESKTOP_AUTOMATIONS_PATH='/api/agent-runtime/automations';
export const DESKTOP_AUTOMATION_RUNS_MAX=50;
export const DESKTOP_AUTOMATION_RUNS_SHOWN=20;
export type DesktopAutomationKind='workroom'|'bot'|'hall';
export type DesktopAutomationSource='workroom'|'bot';
export type DesktopAutomationState='active'|'paused'|'needs-human'|'stopped'|'expired'|'finished';
export type DesktopAutomationRunState=WorkroomScheduleRunState|BotRoutineRunState;
export interface DesktopAutomationRun {
  id:string; state:DesktopAutomationRunState; startedAt:number; updatedAt:number; reason:string;
  /** A workroom run whose outcome only the person can settle (the existing `review` operation). */
  reviewable:boolean;
}
export interface DesktopAutomation {
  kind:DesktopAutomationKind; id:string; revision:number; title:string; agent:string|null; state:DesktopAutomationState;
  /** Minutes between runs; null runs once. */
  everyMinutes:number|null; nextAt:number|null;
  /** The host checks again at this time (a deferred run); null when it is not waiting to retry. */
  retryAt:number|null; expiresAt:number|null; runs:number; maxRuns:number|null;
  lastRun:DesktopAutomationRun|null; reason:string;
  /** Workroom: the session the schedule now runs in (currentSessionId ?? binding.sessionId). */
  sessionId:string|null;
  /** Whether that session is running now. Resume, edit and run-now need it (run-now also works with auto restore). */
  sessionLive:boolean; autoRestore:boolean; targetId:string|null; targetLabel:string|null;
  botId:string|null; botLabel:string|null;
  /** Runs whose outcome is unknown and still waits for the person. */
  unknownRuns:number;
}
/** A maintenance step that failed: the reason automations stopped although every row looks fine. */
export interface DesktopAutomationProblem {source:DesktopAutomationSource; message:string; since:number; lastAt:number; count:number}
export interface DesktopAutomationList {
  automations:DesktopAutomation[];
  /** Sources that could not be read this time; their rows are missing. */
  unread:DesktopAutomationSource[];
  problems:DesktopAutomationProblem[];
  /** The installed host runs workroom schedules (a dev sidecar does not). */
  hostEnabled:boolean;
  now:number;
}
export type DesktopAutomationsRequest=
  | {operation:'list'}
  | {operation:'runs'; kind:DesktopAutomationSource; id:string; limit?:number};

const plain=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const AUTOMATION_ID=/^[A-Za-z0-9_-]{1,128}$/;
export function parseDesktopAutomationsRequest(value:unknown):DesktopAutomationsRequest{
  if(!plain(value)||typeof value.operation!=='string')throw Error('자동화 요청을 확인하세요.');
  const exact=(keys:readonly string[])=>{if(Object.keys(value).some(k=>!keys.includes(k)))throw Error('지원하지 않는 자동화 요청 항목입니다.');};
  if(value.operation==='list'){exact(['operation']);return {operation:'list'};}
  if(value.operation==='runs'){
    exact(['operation','kind','id','limit']);
    if(value.kind!=='workroom'&&value.kind!=='bot')throw Error('자동화 종류를 확인하세요.');
    if(typeof value.id!=='string'||!AUTOMATION_ID.test(value.id))throw Error('자동화를 다시 선택하세요.');
    if(value.limit!==undefined&&(!Number.isSafeInteger(value.limit)||Number(value.limit)<1||Number(value.limit)>DESKTOP_AUTOMATION_RUNS_MAX))
      throw Error(`실행 기록은 1~${DESKTOP_AUTOMATION_RUNS_MAX}건까지 읽습니다.`);
    return value.limit===undefined?{operation:'runs',kind:value.kind,id:value.id}:{operation:'runs',kind:value.kind,id:value.id,limit:Number(value.limit)};
  }
  throw Error('지원하지 않는 자동화 동작입니다.');
}

const cut=(value:string,max:number)=>[...value].length>max?`${[...value].slice(0,max-1).join('').trimEnd()}…`:value;
const clean=(value:unknown)=>typeof value==='string'?value.replace(/[\x00-\x1f\x7f]+/g,' ').replace(/\s+/g,' ').trim():'';
const minutes=(ms:number)=>ms>0?Math.max(1,Math.round(ms/60_000)):null;
const workroomRun=(r:WorkroomScheduleRun):DesktopAutomationRun=>({id:r.id,state:r.state,startedAt:r.startedAt,updatedAt:r.updatedAt,
  reason:cut(clean(r.reason),300),reviewable:r.state==='unknown'});
const botRun=(r:NonNullable<AgentsToZBotRoutine['lastRun']>):DesktopAutomationRun=>({id:r.id,state:r.state,startedAt:r.at,updatedAt:r.at,
  reason:cut(clean(r.reason),300),reviewable:false});
export const desktopWorkroomRuns=(runs:readonly WorkroomScheduleRun[],limit=DESKTOP_AUTOMATION_RUNS_SHOWN)=>
  [...runs].sort((a,b)=>b.startedAt-a.startedAt).slice(0,limit).map(workroomRun);
export const desktopBotRuns=(routine:AgentsToZBotRoutine|undefined)=>routine?.lastRun?[botRun(routine.lastRun)]:[];

const ORDER:Record<DesktopAutomationState,number>={'needs-human':0,active:1,paused:2,stopped:3,expired:3,finished:3};
const ENDED:readonly DesktopAutomationState[]=['stopped','expired','finished'];
export const desktopAutomationEnded=(a:Pick<DesktopAutomation,'state'>)=>ENDED.includes(a.state);

/** Mac side: the desktop rows, from the same three sources as the phone view. `runs` is every stored run, newest first. */
export function buildDesktopAutomations(input:{
  schedules:readonly WorkroomSchedule[]; runs:readonly WorkroomScheduleRun[]; routines:readonly AgentsToZBotRoutine[];
  hall:HallAutomationStatus|null; now:number; hostEnabled:boolean;
  sessionLive(sessionId:string):boolean; targetLabel(targetId:string):string|null; botLabel(botId:string):string|null;
  unread?:readonly DesktopAutomationSource[]; problems?:readonly DesktopAutomationProblem[];
}):DesktopAutomationList{
  const rows:DesktopAutomation[]=[];
  const last=new Map<string,WorkroomScheduleRun>(),unknown=new Map<string,number>();
  for(const run of input.runs){
    const prior=last.get(run.scheduleId);if(!prior||run.startedAt>prior.startedAt)last.set(run.scheduleId,run);
    if(run.state==='unknown')unknown.set(run.scheduleId,(unknown.get(run.scheduleId)??0)+1);
  }
  const hallRun=input.hall?.run;
  const lastHallRun:DesktopAutomationRun|null=hallRun?{id:hallRun.id,
    state:!hallRun.settled?'submitted':hallRun.replied===hallRun.total&&hallRun.total>0?'completed':hallRun.replied>0?'unknown':'failed',
    startedAt:hallRun.at,updatedAt:hallRun.updatedAt,reason:'',reviewable:false}:null;
  if(input.hall?.enabled)rows.push({kind:'hall',id:HALL_AUTOMATION_ID,revision:0,title:HALL_REPORT_TITLE,agent:null,
    state:input.hall.lead==='self'||input.hall.lead==='other'?'active':'paused',everyMinutes:typeof input.hall.nextAt==='number'?null:360,
    nextAt:hallAutomationNextAt(input.hall,input.now),retryAt:null,expiresAt:null,runs:hallRun?1:0,maxRuns:null,lastRun:lastHallRun,
    reason:hallAutomationNote(input.hall),sessionId:null,sessionLive:false,autoRestore:false,targetId:null,targetLabel:null,
    botId:null,botLabel:null,unknownRuns:0});
  for(const s of input.schedules){
    const sessionId=s.currentSessionId??s.binding.sessionId,lastRun=last.get(s.id);
    let live=false;try{live=input.sessionLive(sessionId);}catch{live=false;}
    rows.push({kind:'workroom',id:s.id,revision:s.revision,title:cut(clean(s.title)||'워크룸 예약',100),agent:cut(clean(s.binding.agent),32)||null,
      state:s.state,everyMinutes:minutes(s.intervalMs),nextAt:s.state==='active'&&s.nextAt>0?s.nextAt:null,
      retryAt:s.state==='active'&&s.retryAt>input.now?s.retryAt:null,expiresAt:s.expiresAt>0?s.expiresAt:null,
      runs:s.runCount,maxRuns:s.maxRuns,lastRun:lastRun?workroomRun(lastRun):null,reason:cut(clean(s.reason),300),
      sessionId,sessionLive:live,autoRestore:s.autoRestore===true,targetId:s.binding.targetId||null,
      targetLabel:s.binding.targetId?input.targetLabel(s.binding.targetId):null,botId:null,botLabel:null,unknownRuns:unknown.get(s.id)??0});
  }
  for(const r of input.routines){
    rows.push({kind:'bot',id:r.id,revision:r.revision,title:cut(clean(r.title)||'아젠투지봇 루틴',100),agent:null,state:r.state,
      everyMinutes:minutes(r.intervalMs),nextAt:r.state==='active'&&r.nextAt>0?r.nextAt:null,
      retryAt:r.state==='active'&&r.retryAt>input.now?r.retryAt:null,expiresAt:r.expiresAt>0?r.expiresAt:null,
      runs:r.runCount,maxRuns:r.maxRuns,lastRun:r.lastRun?botRun(r.lastRun):null,reason:cut(clean(r.reason),300),
      sessionId:null,sessionLive:false,autoRestore:false,targetId:null,targetLabel:null,botId:r.botId,botLabel:input.botLabel(r.botId),
      unknownRuns:r.lastRun?.state==='unknown'?1:0});
  }
  // Waiting on the person first, then by the next run; ended ones last, newest first.
  rows.sort((a,b)=>ORDER[a.state]-ORDER[b.state]||(a.nextAt??Infinity)-(b.nextAt??Infinity)
    ||(b.lastRun?.startedAt??0)-(a.lastRun?.startedAt??0)||a.title.localeCompare(b.title,'ko'));
  return {automations:rows,unread:[...new Set(input.unread??[])],problems:[...(input.problems??[])],hostEnabled:input.hostEnabled,now:input.now};
}

// ----- Labels and the row's own 「왜 안 돌았는지」 line (shared by the panel and its tests) -----

export const DESKTOP_AUTOMATION_KIND_LABEL:Record<DesktopAutomationKind,string>={workroom:'워크룸 예약',bot:'아젠투지봇 루틴',hall:HALL_REPORT_TITLE};
export const DESKTOP_AUTOMATION_STATE_LABEL:Record<DesktopAutomationState,string>={active:'켜짐',paused:'일시정지','needs-human':'확인 필요',stopped:'끝냄',expired:'기간 끝',finished:'마침'};
const WORKROOM_RUN_LABEL:Record<WorkroomScheduleRunState,string>={dispatching:'보내는 중',submitted:'보냄 · 결과 기다림',completed:'응답 완료',unknown:'결과 확인 필요',failed:'실행 종료',reviewed:'확인함'};
const BOT_RUN_LABEL:Record<BotRoutineRunState,string>={sending:'보내는 중',written:'보냄','not-sent':'보내지 않음',unknown:'보냈는지 확인 필요'};
export function desktopAutomationRunLabel(kind:DesktopAutomationKind,state:DesktopAutomationRunState):string{
  if(kind==='bot')return BOT_RUN_LABEL[state as BotRoutineRunState]??'확인 필요';
  if(kind==='hall')return state==='submitted'?'응답 수집 중':state==='completed'?'수집 완료':state==='unknown'?'일부 응답':'수집 종료';
  return WORKROOM_RUN_LABEL[state as WorkroomScheduleRunState]??'확인 필요';
}
export function desktopAutomationCadence(everyMinutes:number|null):string{
  if(everyMinutes===null)return '한 번';
  if(everyMinutes===7*24*60)return '매주';
  if(everyMinutes===24*60)return '매일';
  if(everyMinutes%(24*60)===0)return `${everyMinutes/(24*60)}일마다`;
  if(everyMinutes%60===0)return `${everyMinutes/60}시간마다`;
  return `${everyMinutes}분마다`;
}
const time=(at:number)=>new Date(at).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
export const SESSION_ENDED_EDIT_REASON='연결된 세션이 끝났습니다 — 세션을 다시 연 뒤 편집하세요';
/**
 * Why it did not run, in one line: the host's own reason first, then what this Mac knows about the session and host.
 * This is the direct answer to 「자동화가 작동 안 하는 것 같다」 — the reason no longer hides in a per-session card.
 */
export function desktopAutomationWhy(a:DesktopAutomation,list:Pick<DesktopAutomationList,'hostEnabled'|'now'>):string{
  const parts:string[]=[];
  if(a.reason)parts.push(a.reason);
  if(a.kind==='workroom'&&a.state==='active'){
    if(!list.hostEnabled)parts.push('설치된 AgentsToZ에서만 예약을 실행합니다');
    if(!a.sessionLive&&!a.autoRestore)parts.push('연결된 세션이 끝나 다음 실행 때 멈춥니다 — 세션을 다시 열어 두세요');
  }
  if(a.state==='active'&&a.retryAt!==null)parts.push(`${time(a.retryAt)}에 다시 확인합니다`);
  if(a.unknownRuns>0)parts.push(`결과를 확인해야 하는 실행 ${a.unknownRuns}건`);
  return parts.join(' · ');
}

// ----- What the row offers (the panel and the tests use the same rules) -----

export interface DesktopAutomationActions {
  pause:boolean; resume:boolean; stop:boolean; runNow:boolean; edit:boolean; remove:boolean;
  /** Why resume, run-now or edit is off, when it is. */
  disabledReason:string;
}
export function desktopAutomationActions(a:DesktopAutomation):DesktopAutomationActions{
  const none={pause:false,resume:false,stop:false,runNow:false,edit:false,remove:false,disabledReason:''};
  if(a.kind==='hall')return {...none,disabledReason:'선임 자리를 따라 보냅니다 · 이 목록에서 바꾸지 않습니다'};
  const live=a.state==='active'||a.state==='paused'||a.state==='needs-human';
  if(a.kind==='bot')return {...none,pause:a.state==='active',resume:a.state==='paused'||a.state==='needs-human',stop:live,
    runNow:a.state==='active',edit:true,remove:false};
  const ended=!live,sessionGone=!a.sessionLive;
  return {
    pause:a.state==='active',
    resume:(a.state==='paused'||a.state==='needs-human')&&!sessionGone,
    stop:live,
    runNow:a.state==='active'&&(!sessionGone||a.autoRestore),
    edit:!ended&&!sessionGone,
    remove:a.sessionId!==null,
    disabledReason:ended?'':sessionGone?SESSION_ENDED_EDIT_REASON:'',
  };
}

export type DesktopAutomationFilter='all'|'on'|'held'|'ended';
export const DESKTOP_AUTOMATION_FILTER_LABEL:Record<DesktopAutomationFilter,string>={all:'전체',on:'켜짐',held:'멈춤·확인 필요',ended:'끝남'};
export function filterDesktopAutomations(rows:readonly DesktopAutomation[],filter:DesktopAutomationFilter,query:string):DesktopAutomation[]{
  return rows.filter(a=>{
    if(filter==='on'&&a.state!=='active')return false;
    if(filter==='held'&&a.state!=='paused'&&a.state!=='needs-human')return false;
    if(filter==='ended'&&!desktopAutomationEnded(a))return false;
    if(!query.trim())return true;
    return [a.title,DESKTOP_AUTOMATION_KIND_LABEL[a.kind],a.targetLabel??'',a.botLabel??'',a.agent??'',a.reason].some(text=>matchesSearchText(text,query));
  });
}

// ----- Client-side check of the answer (the panel trusts nothing it did not check) -----

const STATES:readonly DesktopAutomationState[]=['active','paused','needs-human','stopped','expired','finished'];
const RUN_STATES:readonly string[]=['dispatching','submitted','completed','unknown','failed','reviewed','sending','written','not-sent'];
const epoch=(v:unknown):v is number=>Number.isSafeInteger(v)&&(v as number)>0&&(v as number)<=8.64e15;
const count=(v:unknown,max:number):v is number=>Number.isSafeInteger(v)&&(v as number)>=0&&(v as number)<=max;
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&[...v].length<=max;
const nullable=<T>(v:unknown,check:(v:unknown)=>v is T):v is T|null=>v===null||check(v);
const invalid=():never=>{throw Error('자동화 응답을 확인하지 못했습니다.');};
function normalizeRun(v:unknown):DesktopAutomationRun{
  if(!plain(v)||!text(v.id,160)||!RUN_STATES.includes(v.state as string)||!epoch(v.startedAt)||!epoch(v.updatedAt)||!text(v.reason,300)||typeof v.reviewable!=='boolean')return invalid();
  return {id:v.id,state:v.state as DesktopAutomationRunState,startedAt:v.startedAt,updatedAt:v.updatedAt,reason:v.reason,reviewable:v.reviewable};
}
export function normalizeDesktopAutomationRuns(input:unknown):DesktopAutomationRun[]{
  if(!Array.isArray(input)||input.length>DESKTOP_AUTOMATION_RUNS_MAX)return invalid();
  return input.map(normalizeRun);
}
export function normalizeDesktopAutomationList(input:unknown):DesktopAutomationList{
  if(!plain(input)||!Array.isArray(input.automations)||input.automations.length>256||!Array.isArray(input.unread)||!Array.isArray(input.problems)
    ||typeof input.hostEnabled!=='boolean'||!epoch(input.now))return invalid();
  const automations=input.automations.map((v):DesktopAutomation=>{
    if(!plain(v)||!['workroom','bot','hall'].includes(v.kind as string)||!text(v.id,128)||!AUTOMATION_ID.test(v.id)||!count(v.revision,1e9)
      ||!text(v.title,100)||!nullable(v.agent,(x):x is string=>text(x,32))||!STATES.includes(v.state as DesktopAutomationState)
      ||!nullable(v.everyMinutes,(x):x is number=>count(x,7*24*60*2))||!nullable(v.nextAt,epoch)||!nullable(v.retryAt,epoch)||!nullable(v.expiresAt,epoch)
      ||!count(v.runs,1e6)||!nullable(v.maxRuns,(x):x is number=>count(x,1e6))||!text(v.reason,300)
      ||!nullable(v.sessionId,(x):x is string=>text(x,128))||typeof v.sessionLive!=='boolean'||typeof v.autoRestore!=='boolean'
      ||!nullable(v.targetId,(x):x is string=>text(x,160))||!nullable(v.targetLabel,(x):x is string=>text(x,120))
      ||!nullable(v.botId,(x):x is string=>text(x,64))||!nullable(v.botLabel,(x):x is string=>text(x,120))||!count(v.unknownRuns,4096))return invalid();
    return {kind:v.kind as DesktopAutomationKind,id:v.id,revision:v.revision,title:v.title,agent:v.agent,state:v.state as DesktopAutomationState,
      everyMinutes:v.everyMinutes,nextAt:v.nextAt,retryAt:v.retryAt,expiresAt:v.expiresAt,runs:v.runs,maxRuns:v.maxRuns,
      lastRun:v.lastRun===null?null:normalizeRun(v.lastRun),reason:v.reason,sessionId:v.sessionId,sessionLive:v.sessionLive,autoRestore:v.autoRestore,
      targetId:v.targetId,targetLabel:v.targetLabel,botId:v.botId,botLabel:v.botLabel,unknownRuns:v.unknownRuns};
  });
  const unread=input.unread.map(v=>v==='workroom'||v==='bot'?v:invalid());
  const problems=input.problems.map((v):DesktopAutomationProblem=>{
    if(!plain(v)||(v.source!=='workroom'&&v.source!=='bot')||!text(v.message,300)||!epoch(v.since)||!epoch(v.lastAt)||!count(v.count,1e9))return invalid();
    return {source:v.source,message:v.message,since:v.since,lastAt:v.lastAt,count:v.count};
  });
  return {automations,unread,problems,hostEnabled:input.hostEnabled,now:input.now};
}

// ----- The maintenance tick: every step runs, and a failed step is kept where the list can show it -----

/**
 * Before 2026-12-06 the host tick awaited its steps in one chain, so a throw from the schedule store (an unreadable key, a busy
 * database) silently skipped the thread checkpoints, Codex auto-remember and every 아젠투지봇 routine — every 15 seconds,
 * with nothing on screen. Each step now runs on its own and its last failure is kept here for 「자동화 · 이 Mac」.
 */
export interface AutomationTickStep {name:string; when?():boolean; run():unknown}
export interface AutomationTickFailure {step:string; message:string; since:number; lastAt:number; count:number}
export const AUTOMATION_TICK_FALLBACK_MESSAGE='자동 실행 단계를 마치지 못했습니다. 다음 확인 때 다시 시도합니다.';
/** Only a Korean sentence from our own stores reaches the screen; anything else (a path, a SQLite message) becomes the fallback. */
export function automationTickMessage(error:unknown):string{
  const message=error instanceof Error?clean(error.message):'';
  return message&&/[가-힣]/.test(message)&&!/(^|\s)(\/|~\/|[A-Za-z]:\\)/.test(message)?cut(message,300):AUTOMATION_TICK_FALLBACK_MESSAGE;
}
export class AutomationTickHealth {
  readonly #failures=new Map<string,AutomationTickFailure>();
  succeeded(step:string){this.#failures.delete(step);}
  /** Records a failed step; true when this is a new failure or a different message (worth one log line). */
  failed(step:string,error:unknown,now:number):boolean{
    const message=automationTickMessage(error),prior=this.#failures.get(step);
    if(prior&&prior.message===message){prior.lastAt=now;prior.count++;return false;}
    this.#failures.set(step,{step,message,since:prior?.since??now,lastAt:now,count:(prior?.count??0)+1});
    return true;
  }
  failure(step:string):AutomationTickFailure|null{const f=this.#failures.get(step);return f?{...f}:null;}
  problems(steps:Readonly<Record<string,DesktopAutomationSource>>):DesktopAutomationProblem[]{
    return Object.entries(steps).flatMap(([step,source])=>{const f=this.#failures.get(step);return f?[{source,message:f.message,since:f.since,lastAt:f.lastAt,count:f.count}]:[];});
  }
}
/** Runs every step in order; one step's throw (or its `when` throwing) never skips the next one. */
export async function runAutomationTickSteps(steps:readonly AutomationTickStep[],health:AutomationTickHealth,now:()=>number=Date.now,
  log?:(step:string,message:string)=>void):Promise<void>{
  for(const step of steps){
    try{
      if(step.when&&!step.when())continue;
      await step.run();
      health.succeeded(step.name);
    }catch(error){
      if(health.failed(step.name,error,now()))log?.(step.name,automationTickMessage(error));
    }
  }
}
