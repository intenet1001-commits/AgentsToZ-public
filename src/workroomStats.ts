import {commonMemoryUuid} from './commonMemoryCrypto';
import type {MobileWorkspaceRequest,MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {weeklyUsageUnsupported} from './weeklyUsageRemote';

/**
 * The phone's 「현황 → 통계」 (docs/plans/agentstoz-bot-rooms-2026-11-28/PLAN.md §11 M4): what this Mac's workrooms did in
 * the last seven days, from the workroom history journal only — numbers with a record behind them.
 *
 * - A run is one workroom session segment (a start, a 「다시 시작」, an 이어 열기). Days are the Mac's local days.
 * - Time counts only runs whose end the journal recorded. A run cut off by a quit or crash has no end, so it is counted as a
 *   run but not as time, and the screen says how many runs the minutes cover — never an estimate.
 * - No title, project, account or prompt leaves the Mac: counts only. Not advertised (the extended feature list is full);
 *   an older Mac refuses `stats.week` as unknown and the view says an update adds it.
 */
export const WORKROOM_STATS_ACTION='stats.week' as const;
export const STATS_DAYS=7;
/** The journal rows read for one answer; beyond this the answer says it is partial. */
export const STATS_MAX_ROWS=5000;
export const STATS_AGENTS=['claude','codex','hermes','agy'] as const;
export type StatsAgent=typeof STATS_AGENTS[number];
export interface WorkroomStatsDay {day:string; runs:number}
export interface WorkroomStats {
  days:WorkroomStatsDay[]; agents:Record<StatsAgent,number>;
  runs:number; ended:number; endedMinutes:number; running:number; partial:boolean;
}
export interface WorkroomSegmentRow {createdAt:string; endedAt:string|null; state:string; agent:string}

const dayKey=(at:number)=>{const d=new Date(at);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
/** Local midnight six days before today: the first instant the seven days cover. */
export function statsSince(now:number){const d=new Date(now);d.setHours(0,0,0,0);d.setDate(d.getDate()-(STATS_DAYS-1));return d.getTime();}

export function buildWorkroomStats(rows:readonly WorkroomSegmentRow[],now:number,partial=false):WorkroomStats{
  const since=statsSince(now),days:WorkroomStatsDay[]=[];
  for(let i=0;i<STATS_DAYS;i++){const d=new Date(since);d.setDate(d.getDate()+i);days.push({day:dayKey(d.getTime()),runs:0});}
  const index=new Map(days.map((d,i)=>[d.day,i]));
  const agents:Record<StatsAgent,number>={claude:0,codex:0,hermes:0,agy:0};
  let runs=0,ended=0,ms=0,running=0;
  for(const row of rows){
    const start=Date.parse(row.createdAt);if(!Number.isFinite(start)||start<since||start>now+60_000)continue;
    const slot=index.get(dayKey(start));if(slot===undefined)continue;
    days[slot]!.runs++;runs++;
    if((STATS_AGENTS as readonly string[]).includes(row.agent))agents[row.agent as StatsAgent]++;
    if(row.state==='running')running++;
    const end=row.endedAt===null?NaN:Date.parse(row.endedAt);
    if(Number.isFinite(end)&&end>=start){ended++;ms+=Math.min(end-start,24*3600_000);}
  }
  return {days,agents,runs,ended,endedMinutes:Math.round(ms/60_000),running,partial};
}

const count=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=1e7;
/** Strict: exactly the keys above, seven well-formed days, counts that add up. Anything else is not shown. */
export function normalizeWorkroomStats(value:unknown):WorkroomStats{
  const fail=()=>{throw Error('통계 응답 형식 오류');};
  if(!value||typeof value!=='object'||Array.isArray(value))return fail();
  const v=value as Record<string,unknown>;
  if(Object.keys(v).sort().join()!=='agents,days,ended,endedMinutes,partial,running,runs')return fail();
  if(!Array.isArray(v.days)||v.days.length!==STATS_DAYS||typeof v.partial!=='boolean'||![v.runs,v.ended,v.endedMinutes,v.running].every(count))return fail();
  const days=v.days.map(d=>{
    if(!d||typeof d!=='object'||Array.isArray(d)||Object.keys(d).sort().join()!=='day,runs'||typeof (d as WorkroomStatsDay).day!=='string'
      ||!/^\d{4}-\d{2}-\d{2}$/.test((d as WorkroomStatsDay).day)||!count((d as WorkroomStatsDay).runs))return fail();
    return {day:(d as WorkroomStatsDay).day,runs:(d as WorkroomStatsDay).runs};
  });
  const a=v.agents as Record<string,unknown>;
  if(!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).sort().join()!==[...STATS_AGENTS].sort().join()||!STATS_AGENTS.every(k=>count(a[k])))return fail();
  const runs=v.runs as number;
  if(days.reduce((n,d)=>n+d.runs,0)!==runs||(v.ended as number)>runs||(v.running as number)>runs||STATS_AGENTS.reduce((n,k)=>n+(a[k] as number),0)>runs)return fail();
  return {days,agents:{claude:a.claude as number,codex:a.codex as number,hermes:a.hermes as number,agy:a.agy as number},
    runs,ended:v.ended as number,endedMinutes:v.endedMinutes as number,running:v.running as number,partial:v.partial};
}

/** The 통계 view's read: null when this Mac predates `stats.week` (remembered per host). */
export async function readWorkroomStats(send:(r:MobileWorkspaceRequest)=>Promise<MobileWorkspaceResult>,targetId:string,host:string,oldHosts:Set<string>){
  if(oldHosts.has(host))return null;
  let answer:MobileWorkspaceResult;
  try{answer=await send({operation:'workspace',targetId,requestId:commonMemoryUuid(),workspace:{action:WORKROOM_STATS_ACTION}});}
  catch(error){if(!weeklyUsageUnsupported(error))throw error;oldHosts.add(host);return null;}
  if(answer.action!==WORKROOM_STATS_ACTION)throw Error('통계 응답을 확인하지 못했습니다.');
  return normalizeWorkroomStats(answer.stats);
}

/** 「3시간 20분」, 「45분」, 「0분」. */
export function statsDuration(minutes:number){const h=Math.floor(minutes/60),m=minutes%60;return h?`${h}시간${m?` ${m}분`:''}`:`${m}분`;}
