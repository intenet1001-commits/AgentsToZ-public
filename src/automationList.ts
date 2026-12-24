import {commonMemoryUuid} from './commonMemoryCrypto';
import type {MobileWorkspaceRequest,MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {weeklyUsageUnsupported} from './weeklyUsageRemote';
import {phoneDateTime} from './phoneTime';
import type {WorkroomSchedule} from './workroomScheduleProtocol';
import type {AgentsToZBotRoutine} from './agentstozBotRoutines';

/**
 * The phone's 자동화 view (docs/plans/agentstoz-bot-rooms-2026-11-28/PLAN.md §11 M3, after Orca mobile's 자동화 screen):
 * what the connected Mac does by itself — workroom schedules, 아젠투지봇 routines and the 전체방 six-hour hall report.
 *
 * - `automation.list` is a new workspace action, not advertised (the extended feature list is full). An older Mac refuses it
 *   as unknown and the view says an update adds it; nothing else falls back.
 * - Read only. A row carries its `id` and `revision` so a later on/off can name exactly what was seen, but this action
 *   changes nothing. Ended items (stopped, expired, finished) are counted, not listed.
 * - The answer is the exclusive `{kind, action, automations}`; every row has exactly eleven keys. No prompt text, session
 *   id, account or path leaves the Mac — the title the person gave is the only free text, and it is shortened to fit.
 */
export const AUTOMATION_LIST_ACTION='automation.list' as const;
/**
 * 「일시 중지」 from the phone (M3 step 2): the one change the phone may make, because it only stops future runs. Turning one
 * back on starts AI work again — possibly with permission bypass — so that stays on the Mac. The request names what the phone
 * saw (`kind`, `id`, `revision`); the Mac refuses a revision that moved, so a repeat is harmless, and the phone never resends
 * a pause whose outcome it did not learn — it reads the list again instead. The answer is the fresh list.
 */
export const AUTOMATION_PAUSE_ACTION='automation.pause' as const;
export interface AutomationTarget {kind:'workroom'|'bot'; id:string; revision:number}
export function isAutomationTarget(v:unknown):v is AutomationTarget{
  return !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===3&&((v as AutomationTarget).kind==='workroom'||(v as AutomationTarget).kind==='bot')
    &&typeof (v as AutomationTarget).id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test((v as AutomationTarget).id)&&Number.isSafeInteger((v as AutomationTarget).revision)
    &&(v as AutomationTarget).revision>=0&&(v as AutomationTarget).revision<=1e9;
}
/** Pausable from the phone: a running workroom schedule or bot routine (the hall report follows the 선임 seat, not a switch). */
export const automationPausable=(row:AutomationRow)=>row.state==='active'&&(row.kind==='workroom'||row.kind==='bot');
export const AUTOMATION_REPLY_BUDGET=8000;
export const AUTOMATION_MAX_ROWS=64+32+1;
export type AutomationKind='workroom'|'bot'|'hall';
const kinds=['workroom','bot','hall'] as const;
export type AutomationState='active'|'paused'|'needs-human';
const liveStates=['active','paused','needs-human'] as const;
export interface AutomationRow {
  kind:AutomationKind; id:string; revision:number; title:string; agent:string|null; state:AutomationState;
  /** Minutes between runs. */
  everyMinutes:number; nextAt:number|null; runs:number; maxRuns:number|null;
  /** Why it waits or stopped, or who sends the hall report — the Mac's own sentence, at most 160 characters. */
  note:string;
}
const ROW_KEYS=['kind','id','revision','title','agent','state','everyMinutes','nextAt','runs','maxRuns','note'] as const;
export interface AutomationList {rows:AutomationRow[]; ended:number; partial:boolean}
const LIST_KEYS=['rows','ended','partial'] as const;
export const HALL_AUTOMATION_ID='hall';
export const HALL_REPORT_TITLE='전체방 정기 업무보고';

const plain=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const count=(v:unknown,max:number):v is number=>Number.isSafeInteger(v)&&(v as number)>=0&&(v as number)<=max;
const epoch=(v:unknown):v is number=>Number.isSafeInteger(v)&&(v as number)>0&&(v as number)<=8.64e15;
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&[...v].length<=max&&!/[\x00-\x1f\x7f]/.test(v);
const invalid=():never=>{throw Error('자동화 응답을 확인하지 못했습니다.');};

export function normalizeAutomationList(input:unknown):AutomationList{
  if(!plain(input)||Object.keys(input).length!==LIST_KEYS.length||!LIST_KEYS.every(k=>Object.hasOwn(input,k)))return invalid();
  const {rows,ended,partial}=input;
  if(!Array.isArray(rows)||rows.length>AUTOMATION_MAX_ROWS||!count(ended,10_000)||typeof partial!=='boolean')return invalid();
  return {ended,partial,rows:rows.map(row=>{
    if(!plain(row)||Object.keys(row).length!==ROW_KEYS.length||!ROW_KEYS.every(k=>Object.hasOwn(row,k)))return invalid();
    if(!kinds.includes(row.kind as AutomationKind)||typeof row.id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(row.id)||!count(row.revision,1e9)
      ||!text(row.title,100)||!(row.title as string).trim()||!(row.agent===null||text(row.agent,32)&&(row.agent as string).length>0)
      ||!liveStates.includes(row.state as AutomationState)||!count(row.everyMinutes,7*24*60)||(row.everyMinutes as number)<1
      ||!(row.nextAt===null||epoch(row.nextAt))||!count(row.runs,1e6)||!(row.maxRuns===null||count(row.maxRuns,1e6))||!text(row.note,160))return invalid();
    return {kind:row.kind as AutomationKind,id:row.id,revision:row.revision as number,title:row.title as string,agent:row.agent as string|null,
      state:row.state as AutomationState,everyMinutes:row.everyMinutes as number,nextAt:row.nextAt as number|null,runs:row.runs as number,
      maxRuns:row.maxRuns as number|null,note:row.note as string};
  })};
}

/**
 * The hall report's next slot after `now` (06·12·18·24시, local — src/hallReport.ts's slots). Computed here because that
 * module uses node:crypto and this one ships in the phone bundle.
 */
export function nextHallReportAt(now:number):number{
  const at=new Date(now);
  return new Date(at.getFullYear(),at.getMonth(),at.getDate(),Math.floor(at.getHours()/6)*6+6,0,0,0).getTime();
}

export type HallLead='self'|'other'|'asleep'|'off';
export interface HallAutomationRun {id:string;at:number;updatedAt:number;replied:number;total:number;settled:boolean}
export interface HallAutomationStatus {enabled:boolean;lead:HallLead;run?:HallAutomationRun;nextAt?:number|null;previousLeadDispatched?:boolean}
export function hallAutomationNextAt(hall:HallAutomationStatus,now:number):number|null{
  if(hall.lead!=='self'&&hall.lead!=='other')return null;
  return hall.nextAt===undefined?nextHallReportAt(now):hall.nextAt;
}
export function hallAutomationNote(hall:HallAutomationStatus):string{
  const run=hall.run;
  if(!run)return hall.previousLeadDispatched?'이 회차는 이전 선임 Mac에서 발송을 시작했습니다 · 이전 선임 Mac의 「아젠투지 대화 › 전체방」에서 확인하세요':HALL_LEAD_NOTE[hall.lead];
  // The phone's one date format (src/phoneTime.ts): toLocaleString read 「12. 12. 오전 06:00」 beside 「다음 12월 12일 12:00」.
  const time=(at:number)=>phoneDateTime(at);
  const result=run.settled?'수집 종료':'응답 수집 중';
  return `최근 ${time(run.at)} · 다른 Mac ${run.replied}/${run.total} 응답 · ${result} · 마지막 집계 ${time(run.updatedAt)} · 아젠투지 대화 › 전체방`;
}
export const HALL_LEAD_NOTE:Record<HallLead,string>={
  self:'이 Mac이 선임이라 이 Mac이 모든 기기에 묻습니다',
  other:'선임 Mac이 보고를 모읍니다 · 보고서는 선임 Mac의 「아젠투지 대화 › 전체방」에서 확인하세요',
  asleep:'선임 자리가 비어 있어 지금은 아무도 묻지 않습니다',
  off:'선임 자리가 없어 보내지 않습니다 · Mac의 「선임 자리」에서 정합니다',
};
const cut=(value:string,max:number)=>[...value].length>max?`${[...value].slice(0,max-1).join('').trimEnd()}…`:value;
const clean=(value:string)=>value.replace(/[\x00-\x1f\x7f]+/g,' ').trim();

/** Mac side: what the phone may see, from the three stores. `partial` says a source could not be read. */
export function buildAutomationList(input:{schedules:readonly WorkroomSchedule[];routines:readonly AgentsToZBotRoutine[];
  hall:HallAutomationStatus|null;now:number;partial?:boolean}):AutomationList{
  const live=(state:string):state is AutomationState=>(liveStates as readonly string[]).includes(state);
  let ended=0;const rows:AutomationRow[]=[];
  if(input.hall?.enabled)rows.push({kind:'hall',id:HALL_AUTOMATION_ID,revision:typeof input.hall.nextAt==='number'?HALL_REPORT_CUSTOM_REVISION:0,title:HALL_REPORT_TITLE,agent:null,
    state:input.hall.lead==='self'||input.hall.lead==='other'?'active':'paused',everyMinutes:360,
    nextAt:hallAutomationNextAt(input.hall,input.now),runs:input.hall.run?1:0,maxRuns:null,
    note:cut(hallAutomationNote(input.hall),160)});
  for(const s of input.schedules){
    if(!live(s.state)){ended++;continue;}
    rows.push({kind:'workroom',id:s.id,revision:s.revision,title:cut(clean(s.title)||'워크룸 예약',100),agent:cut(clean(s.binding.agent),32)||null,state:s.state,
      everyMinutes:Math.max(1,Math.min(7*24*60,Math.round(s.intervalMs/60_000))),nextAt:s.state==='active'&&s.nextAt>0?s.nextAt:null,
      runs:Math.min(s.runCount,1e6),maxRuns:Math.min(s.maxRuns,1e6),note:cut(clean(s.reason),160)});
  }
  for(const r of input.routines){
    if(!live(r.state)){ended++;continue;}
    rows.push({kind:'bot',id:r.id,revision:r.revision,title:cut(clean(r.title)||'아젠투지봇 루틴',100),agent:null,state:r.state,
      everyMinutes:Math.max(1,Math.min(7*24*60,Math.round(r.intervalMs/60_000))),nextAt:r.state==='active'&&r.nextAt>0?r.nextAt:null,
      runs:Math.min(r.runCount,1e6),maxRuns:Math.min(r.maxRuns,1e6),note:cut(clean(r.reason),160)});
  }
  // Waiting on the person first, then by the next run.
  const order={'needs-human':0,active:1,paused:2} as const;
  rows.sort((a,b)=>order[a.state]-order[b.state]||(a.nextAt??Infinity)-(b.nextAt??Infinity));
  return fitAutomationList({rows,ended,partial:!!input.partial});
}

/** Keep the answer inside the phone's envelope: shorten titles and notes, then drop the last rows and say so. */
export function fitAutomationList(list:AutomationList,budget=AUTOMATION_REPLY_BUDGET):AutomationList{
  const size=(value:AutomationList)=>new TextEncoder().encode(JSON.stringify(value)).length;
  if(size(list)<=budget)return list;
  for(const [title,note] of [[40,80],[20,40],[12,0]] as const){
    const next={...list,rows:list.rows.map(row=>({...row,title:cut(row.title,title),note:note?cut(row.note,note):''}))};
    if(size(next)<=budget)return next;
  }
  let rows=list.rows.map(row=>({...row,title:cut(row.title,12),note:''}));
  while(rows.length>1&&size({...list,rows,partial:true})>budget)rows=rows.slice(0,-1);
  return {...list,rows,partial:true};
}

/** Ask once per connected Mac; an older Mac's refusal is remembered (`oldHosts`) and the view says an update adds it. */
export async function readAutomationList(send:(r:MobileWorkspaceRequest)=>Promise<MobileWorkspaceResult>,targetId:string,host:string,oldHosts:Set<string>){
  if(oldHosts.has(host))return null;
  let answer:MobileWorkspaceResult;
  try{answer=await send({operation:'workspace',targetId,requestId:commonMemoryUuid(),workspace:{action:AUTOMATION_LIST_ACTION}});}
  catch(error){if(!weeklyUsageUnsupported(error))throw error;oldHosts.add(host);return null;}
  if(answer.action!==AUTOMATION_LIST_ACTION)throw Error('자동화 응답을 확인하지 못했습니다.');
  return normalizeAutomationList(answer.automations);
}

/** Pause what the phone saw; answers the fresh list. Sent as a press, once — never again by itself. */
export async function pauseAutomation(send:(r:MobileWorkspaceRequest)=>Promise<MobileWorkspaceResult>,targetId:string,target:AutomationTarget){
  const answer=await send({operation:'workspace',targetId,requestId:commonMemoryUuid(),workspace:{action:AUTOMATION_PAUSE_ACTION,automation:target}});
  if(answer.action!==AUTOMATION_PAUSE_ACTION)throw Error('자동화 응답을 확인하지 못했습니다.');
  return normalizeAutomationList(answer.automations);
}

/** 「매일」, 「6시간마다」, 「30분마다」, 「3일마다」, 「매주」 — Orca's cadence line in plain Korean. */
export function automationCadence(minutes:number):string{
  if(minutes===7*24*60)return '매주';
  if(minutes===24*60)return '매일';
  if(minutes%(24*60)===0)return `${minutes/(24*60)}일마다`;
  if(minutes%60===0)return `${minutes/60}시간마다`;
  return `${minutes}분마다`;
}
export const HALL_REPORT_CADENCE='매일 06·12·18·24시';
export const HALL_REPORT_CUSTOM_REVISION=1;
