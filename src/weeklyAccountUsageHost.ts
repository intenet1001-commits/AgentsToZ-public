import type {CliAccountAgent,CliAccountSummary} from './cliAccountProtocol';
import {HOST_CLI_ACCOUNT_ID} from './cliAccountProtocol';
import type {WeeklyAccountRow} from './weeklyAccountUsage';
import type {WorkroomWeeklyUsageResult} from './workroomWeeklyUsageReader';
import type {WeeklyBucket,WeeklyUsage} from './weeklyUsage';
import {weeklyUsageFigure} from './weeklyUsageDisplay';
import {CLAUDE_USAGE_NOT_CONNECTED} from './claudeAccountWeeklyUsage';
import {fitUsageLimits,liveWindow,type ExtendedUsageLimitRow,type UsageLimitRow,type UsageLimitSource,type UsageWindow} from './usageLimits';

interface AccountGroup {item:CliAccountSummary; members:string[]; macDefault:boolean}
export function weeklyAccountGroups(items:CliAccountSummary[],aliases:Record<string,string>,mac:string|null):AccountGroup[]{
  return items.filter(item=>!aliases[item.id]).map(item=>{
    const members=[item.id,...items.filter(other=>aliases[other.id]===item.id).map(other=>other.id)];
    return {item,members,macDefault:members.includes(mac??HOST_CLI_ACCOUNT_ID)};
  });
}

/** A live Workroom might be using any alias, including the original Mac login. */
export function claudeGroupObservation(group:AccountGroup,read:(id:string)=>WorkroomWeeklyUsageResult){
  const observations=group.members.map(read);
  const latest=observations.reduce((best,next)=>(next.checkedAt??'')>(best.checkedAt??'')||!best.checkedAt&&!next.checkedAt&&next.reportChecking&&!best.reportChecking?next:best);
  return {...latest,accountId:group.item.id};
}

/** One account's reading: the weekly figure the dock shows, and the five-hour window when the source gives one. */
type Figure=Pick<WeeklyAccountRow,'state'|'remaining'|'reset'|'at'>&{session:UsageWindow|null;monthly?:UsageWindow|null;source?:UsageLimitSource};
const empty=(state:WeeklyAccountRow['state']):Figure=>({state,remaining:null,reset:null,at:null,session:null});
type CodexResult={state:'ready'|'no-weekly'|'unavailable';checkedAt:string|null;buckets:WeeklyBucket[];session?:UsageWindow|null;monthly?:UsageWindow|null};
function figure(value:CodexResult|WorkroomWeeklyUsageResult):Figure{
  const bucket=value.buckets[0],at=Date.parse(value.checkedAt??''),session=value.session??null;
  const source='reason' in value?value.source??'statusline':'live';
  const monthly='monthly' in value?value.monthly??null:null;
  if(bucket&&Number.isFinite(at))return {state:'ready',remaining:bucket.remainingPercent,reset:bucket.resetsAt,at,session,monthly,source};
  if(value.state==='no-weekly'&&Number.isFinite(at))return {...empty('no-weekly'),at,session,monthly,source};
  if('reportChecking' in value&&value.reportChecking)return empty('checking');
  // A Claude folder without our hook stays 「waiting」 for ever; say 「확인 안 됨」 so the phone shows how to connect it (2026-12-12).
  const notConnected='reason' in value&&value.reason===CLAUDE_USAGE_NOT_CONNECTED;
  return empty(value.state==='waiting'&&!notConnected?'waiting':'unavailable');
}

/** The phone's 사용량 row for the same reading: a five-hour window alone is a reading too (Codex without a weekly window). */
export function usageLimitRow(row:Pick<WeeklyAccountRow,'provider'|'label'|'macDefault'>,value:Figure,now:number):UsageLimitRow{
  const weekly=value.state==='ready'?liveWindow({remaining:value.remaining!,reset:value.reset},now):null;
  const session=value.at!==null?liveWindow(value.session,now):null;
  if(value.at!==null&&(weekly||session))return {...row,state:'ready',session,weekly,at:value.at};
  if(value.at!==null)return {...row,state:'no-limits',session:null,weekly:null,at:value.at};
  return {...row,state:value.state==='ready'||value.state==='no-weekly'?'unavailable':value.state,session:null,weekly:null,at:null};
}

/** Keep the old projection exact; v2 alone can represent a 30-day-only account or provenance. */
export function extendedUsageLimitRow(row:Pick<WeeklyAccountRow,'provider'|'label'|'macDefault'>,value:Figure,now:number):ExtendedUsageLimitRow{
  const legacy=usageLimitRow(row,value,now);
  const monthly=row.provider==='codex'&&value.at!==null?liveWindow(value.monthly??null,now):null;
  const source=legacy.at===null?null:value.source??(row.provider==='codex'?'live':'statusline');
  return {...legacy,state:monthly?'ready':legacy.state,monthly,source};
}

/** The relay poll never waits for a queue of CLI subprocesses. Return every name, including still-pending reads. */
export function createWeeklyAccountReader(deps:AccountUsageDeps){return createAccountUsageReader(deps).weekly;}

type AccountUsageDeps={
  groups:(agent:CliAccountAgent)=>AccountGroup[];claude:(id:string)=>WorkroomWeeklyUsageResult;
  codex:(id:string)=>Promise<CodexResult>;agy:(id:string)=>WeeklyUsage|null;now?:()=>number;waitMs?:number;
};
/**
 * Both phone views from one reading: `weekly` (`usage.weekly.accounts`, unchanged) and `limits` (`usage.limits`, the
 * 사용량 tab). They share the Codex cache, so asking for both never starts a second Codex read.
 */
export function createAccountUsageReader(deps:AccountUsageDeps){
  const cache=new Map<string,{value:Figure;at:number}>();
  let flight:Promise<void>|null=null;
  const now=deps.now??Date.now;
  const read=async ()=>{
    const groups=(['claude','codex','agy'] as const).flatMap(deps.groups);
    const codex=groups.filter(g=>g.item.agent==='codex');
    for(const id of cache.keys())if(!codex.some(g=>g.item.id===id))cache.delete(id);
    const due=codex.filter(g=>!cache.has(g.item.id)||now()-cache.get(g.item.id)!.at>=30_000);
    if(!flight&&due.length){
      flight=(async()=>{
        for(const {item} of due){
          let value:Figure;
          try{value=figure(await deps.codex(item.id));}catch{value=empty('unavailable');}
          cache.set(item.id,{value,at:now()});
        }
      })().finally(()=>{flight=null;});
    }
    if(flight){
      let timer:ReturnType<typeof setTimeout>|undefined;
      try{await Promise.race([flight,new Promise<void>(resolve=>{timer=setTimeout(resolve,deps.waitMs??1000);})]);}
      finally{clearTimeout(timer);}
    }
    return groups.map(group=>{
      const {item,macDefault}=group;
      // Re-encode ill-formed UTF-16 from a legacy label so even 24 maximal names fit the 8500-byte envelope.
      const label=item.id===HOST_CLI_ACCOUNT_ID?'이 Mac 원래 로그인':new TextDecoder().decode(new TextEncoder().encode(item.label));
      const agy=item.agent==='agy'?deps.agy(item.id):null;
      const lowest=agy?weeklyUsageFigure(agy.buckets,now()).lowest:null;
      const at=Date.parse(agy?.checkedAt??'');
      const agyFigure:Figure=lowest&&Number.isFinite(at)?
        {state:'ready',remaining:lowest.remainingPercent,reset:lowest.resetsAt,at,session:null}:
        empty(agy?.connected?'waiting':agy?.canConnect?'unavailable':'unsupported');
      const value=item.agent==='claude'?figure(claudeGroupObservation(group,deps.claude)):
        item.agent==='codex'?(cache.get(item.id)?.value??empty('checking')):agyFigure;
      return {row:{provider:item.agent,label,macDefault},value};
    });
  };
  return {
    weekly:async ():Promise<WeeklyAccountRow[]>=>(await read()).map(({row,value})=>{
      const {session:_session,monthly:_monthly,source:_source,...weekly}=value;return {...row,...weekly};
    }),
    limits:async ():Promise<UsageLimitRow[]>=>fitUsageLimits((await read()).map(({row,value})=>usageLimitRow(row,value,now()))),
    extended:async ():Promise<ExtendedUsageLimitRow[]>=>fitUsageLimits((await read()).map(({row,value})=>extendedUsageLimitRow(row,value,now()))),
  };
}
