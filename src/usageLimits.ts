import {CLI_ACCOUNT_MAX_PROFILES,cliAccountAgent,cliAccountLabel,type CliAccountAgent} from './cliAccountProtocol';
import {commonMemoryUuid} from './commonMemoryCrypto';
import type {MobileWorkspaceRequest,MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {weeklyUsageUnsupported} from './weeklyUsageRemote';

/**
 * The phone's 사용량 tab (docs/plans/agentstoz-bot-rooms-2026-11-28/PLAN.md §11 M1): every CLI account registered on the
 * connected Mac, each with its five-hour and seven-day window — the Orca mobile layout, but for every account, not one.
 *
 * - `usage.limits` is a new workspace action, not advertised (the extended feature list is full). An older Mac refuses
 *   it as an unknown action and the phone falls back to `usage.weekly.accounts` / `usage.weekly`, so no card DTO,
 *   `AiTerminalSummary` or protocol version changes.
 * - The answer is the exclusive `{kind, action, usageLimits}`. Every row has exactly seven keys; a window is
 *   `{remaining, reset}` (percent left 0–100, reset in epoch seconds or null). Read only: 「사용량 연결」 stays on the Mac.
 * - The five-hour figure comes from the same place as the weekly one: Claude's statusline `five_hour` (hook v6,
 *   `session` next to `buckets`) and Codex's app-server window of 300 minutes. A window is never guessed from its slot.
 */
export const USAGE_LIMITS_ACTION='usage.limits' as const;
/** Separate read-only action: legacy phones still get exactly the original seven-key rows. */
export const USAGE_LIMITS_V2_ACTION='usage.limits.v2' as const;
export const USAGE_LIMITS_REPLY_BUDGET=8000;
export const SESSION_WINDOW_MINUTES=300;
export const MONTHLY_WINDOW_MINUTES=43200;
export interface UsageWindow {remaining:number;reset:number|null}
const states=['ready','no-limits','waiting','checking','unsupported','unavailable'] as const;
export type UsageLimitState=typeof states[number];
export interface UsageLimitRow {
  provider:CliAccountAgent; label:string; macDefault:boolean; state:UsageLimitState;
  session:UsageWindow|null; weekly:UsageWindow|null; at:number|null;
}
export type UsageLimitSource='live'|'statusline'|null;
export interface ExtendedUsageLimitRow extends UsageLimitRow {
  monthly:UsageWindow|null; source:UsageLimitSource;
}
/** A legacy response intentionally has neither extended field. */
export type UsageLimitViewRow=UsageLimitRow & Partial<Pick<ExtendedUsageLimitRow,'monthly'|'source'>>;
const ROW_KEYS=['provider','label','macDefault','state','session','weekly','at'] as const;

const finite=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v);
function plain(v:unknown):v is Record<string,unknown>{return !!v&&typeof v==='object'&&!Array.isArray(v);}

/** A window as an observation file keeps it (`{remainingPercent, resetsAt}`), or null when absent or malformed. */
export function usageWindowFromFile(value:unknown):UsageWindow|null{
  if(!plain(value)||!finite(value.remainingPercent)||value.remainingPercent<0||value.remainingPercent>100)return null;
  const reset=value.resetsAt;
  if(!(reset===null||reset===undefined||finite(reset)&&reset>0))return null;
  return {remaining:value.remainingPercent,reset:finite(reset)?reset:null};
}

type RateWindow={used_percent?:unknown;window_minutes?:unknown;resets_at?:unknown}|null|undefined;
/** Codex's five-hour window: picked by its length (300 minutes), the same rule as the weekly one (src/workroomWeeklyLimit.ts). */
export function pickSessionWindow(rateLimits:{primary?:RateWindow;secondary?:RateWindow}|null|undefined):UsageWindow|null{
  return pickWindow(rateLimits,SESSION_WINDOW_MINUTES);
}
export function pickMonthlyWindow(rateLimits:{primary?:RateWindow;secondary?:RateWindow}|null|undefined):UsageWindow|null{
  return pickWindow(rateLimits,MONTHLY_WINDOW_MINUTES);
}
function pickWindow(rateLimits:{primary?:RateWindow;secondary?:RateWindow}|null|undefined,minutes:number):UsageWindow|null{
  for(const window of [rateLimits?.primary,rateLimits?.secondary]){
    if(!window||window.window_minutes!==minutes||!finite(window.used_percent))continue;
    const used=Math.max(0,Math.min(100,window.used_percent));
    return {remaining:Math.round((100-used)*10)/10,reset:finite(window.resets_at)&&window.resets_at>0?window.resets_at:null};
  }
  return null;
}

function normalizeWindow(value:unknown):UsageWindow|null{
  if(value===null)return null;
  const invalid=()=>{throw Error('계정별 사용량 응답을 확인하지 못했습니다.');};
  if(!plain(value)||Object.keys(value).length!==2||!Object.hasOwn(value,'remaining')||!Object.hasOwn(value,'reset'))return invalid();
  if(!finite(value.remaining)||value.remaining<0||value.remaining>100)return invalid();
  if(!(value.reset===null||finite(value.reset)&&value.reset>0))return invalid();
  return {remaining:value.remaining,reset:value.reset as number|null};
}

export function normalizeUsageLimits(input:unknown):UsageLimitRow[]{
  const invalid=()=>{throw Error('계정별 사용량 응답을 확인하지 못했습니다.');};
  if(!Array.isArray(input)||input.length>CLI_ACCOUNT_MAX_PROFILES+3)return invalid();
  return input.map(row=>{
    if(!plain(row)||Object.keys(row).length!==ROW_KEYS.length||!ROW_KEYS.every(k=>Object.hasOwn(row,k))||!cliAccountAgent(row.provider)
      ||typeof row.label!=='string'||!cliAccountLabel(row.label)||typeof row.macDefault!=='boolean'||!states.includes(row.state as UsageLimitState))return invalid();
    const session=normalizeWindow(row.session),weekly=normalizeWindow(row.weekly);
    const checked=row.state==='ready'||row.state==='no-limits';
    if(checked?!(Number.isSafeInteger(row.at)&&(row.at as number)>0&&(row.at as number)<=8.64e15):row.at!==null)return invalid();
    if(row.state==='ready'?!session&&!weekly:session||weekly)return invalid();
    return {provider:row.provider as CliAccountAgent,label:row.label,macDefault:row.macDefault,state:row.state as UsageLimitState,session,weekly,at:row.at as number|null};
  });
}

/** Strict v2 rows. A monthly-only account is ready in v2 but not in the legacy weekly projection. */
export function normalizeExtendedUsageLimits(input:unknown):ExtendedUsageLimitRow[]{
  const invalid=()=>{throw Error('계정별 사용량 응답을 확인하지 못했습니다.');};
  if(!Array.isArray(input)||input.length>CLI_ACCOUNT_MAX_PROFILES+3)return invalid();
  return input.map(row=>{
    if(!plain(row)||Object.keys(row).length!==ROW_KEYS.length+2||!ROW_KEYS.every(k=>Object.hasOwn(row,k))
      ||!Object.hasOwn(row,'monthly')||!Object.hasOwn(row,'source'))return invalid();
    const {monthly:rawMonthly,source,...base}=row;
    const monthly=normalizeWindow(rawMonthly);
    if(monthly&&(base.provider!=='codex'||base.state!=='ready'))return invalid();
    const legacy=normalizeUsageLimits([{...base,state:monthly&&base.session===null&&base.weekly===null?'no-limits':base.state}])[0]!;
    if(legacy.at===null?source!==null:source!=='live'&&source!=='statusline')return invalid();
    if(monthly&&source!=='live')return invalid();
    return {...legacy,state:base.state as UsageLimitState,monthly,source:source as UsageLimitSource};
  });
}

/**
 * Keep the answer inside the phone's envelope: when 27 rows of 64-character names would not fit, names are shortened
 * (longest first is not needed — every name over the limit gets the same cut) until the encoded rows do.
 */
export function fitUsageLimits<T extends UsageLimitRow>(rows:T[],budget=USAGE_LIMITS_REPLY_BUDGET):T[]{
  const size=(value:T[])=>new TextEncoder().encode(JSON.stringify(value)).length;
  if(size(rows)<=budget)return rows;
  for(const limit of [32,20,12,6]){
    const cut=rows.map(row=>[...row.label].length>limit?{...row,label:`${[...row.label].slice(0,limit-1).join('').trimEnd()}…`}:row);
    if(size(cut)<=budget)return cut;
  }
  return rows.slice(0,Math.max(1,Math.floor(rows.length/2)));
}

/** Ask once per connected Mac; only the explicit refusal of an older Mac records it as old (it is never asked again). */
export async function readUsageLimits(send:(r:MobileWorkspaceRequest)=>Promise<MobileWorkspaceResult>,targetId:string,host:string,oldHosts:Set<string>){
  if(oldHosts.has(host))return null;
  let answer:MobileWorkspaceResult;
  try{answer=await send({operation:'workspace',targetId,requestId:commonMemoryUuid(),workspace:{action:USAGE_LIMITS_ACTION}});}
  catch(error){if(!weeklyUsageUnsupported(error))throw error;oldHosts.add(host);return null;}
  if(answer.action!==USAGE_LIMITS_ACTION)throw Error('계정별 사용량 응답을 확인하지 못했습니다.');
  return normalizeUsageLimits(answer.usageLimits);
}

/** Probe v2 once per host; only an explicit unsupported-action refusal falls back to v1. */
export async function readExtendedUsageLimits(send:(r:MobileWorkspaceRequest)=>Promise<MobileWorkspaceResult>,targetId:string,host:string,oldHosts:Set<string>,legacyHosts:Set<string>):Promise<UsageLimitViewRow[]|null>{
  if(oldHosts.has(host))return null;
  if(!legacyHosts.has(host)){
    let answer:MobileWorkspaceResult;
    try{answer=await send({operation:'workspace',targetId,requestId:commonMemoryUuid(),workspace:{action:USAGE_LIMITS_V2_ACTION}});}
    catch(error){
      if(!weeklyUsageUnsupported(error))throw error;
      legacyHosts.add(host);
      return readUsageLimits(send,targetId,host,oldHosts);
    }
    if(answer.action!==USAGE_LIMITS_V2_ACTION)throw Error('계정별 사용량 응답을 확인하지 못했습니다.');
    return normalizeExtendedUsageLimits(answer.usageLimits);
  }
  return readUsageLimits(send,targetId,host,oldHosts);
}

/** Used share of a window, rounded for the bar and its label (Orca reads 「48%」 as used). */
export function usedPercent(window:UsageWindow):number{return Math.round(Math.max(0,Math.min(100,100-window.remaining)));}

/** 「1일 16시간 뒤 초기화」 / 「6시간 53분 뒤 초기화」 / 「곧 초기화」, or '' with no reset time. */
export function resetCountdown(reset:number|null,now:number):string{
  if(reset===null)return '';
  const left=reset*1000-now;
  if(left<=0)return '초기화됨';
  const minutes=Math.floor(left/60_000);
  const days=Math.floor(minutes/1440),hours=Math.floor(minutes%1440/60),mins=minutes%60;
  const text=days>0?`${days}일 ${hours}시간`:hours>0?`${hours}시간 ${mins}분`:`${Math.max(1,mins)}분`;
  return `${text} 뒤 초기화`;
}

/** A window whose reset has passed tells nothing about the current one. */
export function liveWindow(window:UsageWindow|null,now:number):UsageWindow|null{
  return window&&(window.reset===null||window.reset*1000>now)?window:null;
}
