/**
 * Machine state of one external AI service (`usage.json`, separate from the person's `keys.json`): per-day calls,
 * per-key state and calendar-UTC-month counters (the app's monthly cap counts here, T5/T7 — never a rolling 30 days),
 * and the daily check counter. Plus the synchronous in-memory limiter (per day, per minute, in flight, with tagged
 * sub-budgets inside the service totals). Server-only.
 *
 * Time naming (13-10): `localDay` is the Mac's calendar day (daily limits), `utcDay` counts checks, `utcMonth` is the
 * provider's billing month — it rolls on the UTC 1st, 09:00 in Korea.
 */
import {lstatSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {withOwnedPortalFileLock} from '../portalFileLock';
import {ExternalAiFsError,checkServiceDir,ensureServiceDir,externalAiFileIo,externalAiServiceDir,readPrivate} from './fsPrivate';
import {EXTERNAL_AI_KEY_STATES,type ExternalAiErrorCode,type ExternalAiKeyState,type ExternalAiServiceId,type ExternalAiServiceSpec} from './protocol';
import type {ExternalAiKeyStateSink} from './keyring';

export function localDay(at:number,timeZone?:string):string{
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(at));
  const get=(t:string)=>parts.find(p=>p.type===t)?.value??'';
  return `${get('year')}-${get('month')}-${get('day')}`;
}
export const utcDay=(at:number)=>new Date(at).toISOString().slice(0,10);
export const utcMonth=(at:number)=>new Date(at).toISOString().slice(0,7);
export function nextUtcMonthStart(at:number):number{const d=new Date(at);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1);}

type Count={calls:number; cost:number};
export interface UsageKey {state:ExternalAiKeyState; until:number|null; checkedAt:number|null; months:Record<string,Count>}
export interface UsageFile {version:1; days:Record<string,Count>; keys:Record<string,UsageKey>; checks:Record<string,number>; updatedAt:string}

const MAX_USAGE_BYTES=262_144;
const DAY=/^\d{4}-\d{2}-\d{2}$/,MONTH=/^\d{4}-\d{2}$/,KEY_ID=/^xk_[0-9a-f]{16}$/;
const plain=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1e12;
const time=(v:unknown)=>v===null||typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
function parseCount(v:unknown):Count|null{
  if(!plain(v)||Object.keys(v).sort().join(',')!=='calls,cost'||!count(v.calls)||!Number.isSafeInteger(v.calls)||!count(v.cost))return null;
  return {calls:v.calls as number,cost:v.cost as number};
}
function parseCounts(v:unknown,shape:RegExp):Record<string,Count>|null{
  if(!plain(v))return null;const out:Record<string,Count>={};
  for(const [k,c] of Object.entries(v)){const p=parseCount(c);if(!shape.test(k)||!p)return null;out[k]=p;}
  return out;
}
/** Exact keys, closed values; anything else is damaged. */
export function parseUsageFile(raw:unknown):UsageFile|null{
  if(!plain(raw)||Object.keys(raw).sort().join(',')!=='checks,days,keys,updatedAt,version'||raw.version!==1||typeof raw.updatedAt!=='string')return null;
  const days=parseCounts(raw.days,DAY);if(!days)return null;
  if(!plain(raw.checks))return null;
  const checks:Record<string,number>={};
  for(const [k,n] of Object.entries(raw.checks)){if(!DAY.test(k)||!count(n)||!Number.isSafeInteger(n))return null;checks[k]=n as number;}
  if(!plain(raw.keys))return null;
  const keys:Record<string,UsageKey>={};
  for(const [id,k] of Object.entries(raw.keys)){
    if(!KEY_ID.test(id)||!plain(k)||Object.keys(k).sort().join(',')!=='checkedAt,months,state,until')return null;
    if(!(EXTERNAL_AI_KEY_STATES as readonly unknown[]).includes(k.state)||!time(k.until)||!time(k.checkedAt))return null;
    const months=parseCounts(k.months,MONTH);if(!months)return null;
    keys[id]={state:k.state as ExternalAiKeyState,until:k.until as number|null,checkedAt:k.checkedAt as number|null,months};
  }
  return {version:1,days,keys,checks,updatedAt:raw.updatedAt};
}
const fresh=(now:number):UsageFile=>({version:1,days:{},keys:{},checks:{},updatedAt:new Date(now).toISOString()});
const newest=(keys:string[])=>keys.reduce((a,b)=>b>a?b:a,'');
const keepNewest=<T>(record:Record<string,T>,n:number)=>{
  const sorted=Object.keys(record).sort();for(const k of sorted.slice(0,Math.max(0,sorted.length-n)))delete record[k];
};

export class ExternalAiUsageStore implements ExternalAiKeyStateSink {
  private readonly now:()=>number;
  private wasDamaged=false;
  constructor(private readonly o:{appDataDir:string; spec:ExternalAiServiceSpec; now?:()=>number; timeZone?:string|(()=>string|undefined)}){this.now=o.now??Date.now;}
  private get dir(){return externalAiServiceDir(this.o.appDataDir,this.o.spec.id);}
  private get file(){return join(this.dir,'usage.json');}
  private tz(){return typeof this.o.timeZone==='function'?this.o.timeZone():this.o.timeZone;}
  /** True after this process moved a damaged file aside, until a key check settles a key (ready or rejected). */
  damaged(){return this.wasDamaged;}
  /**
   * Reads without any side effect. `missing` is a file that does not exist yet; `unreadable` is any failure to read
   * (open/fstat error, a loose mode, a link, a hard link); `damaged` is a file that WAS read but is not a usage file.
   * Only `change()` moves a damaged file aside, under the usage lock (a read failure is never treated as damage).
   */
  private read():{status:'ok'; file:UsageFile}|{status:'missing'|'unreadable'|'damaged'}{
    try{if(checkServiceDir(this.o.appDataDir,this.o.spec.id)==='missing')return {status:'missing'};}catch{return {status:'unreadable'};}
    let s;try{s=lstatSync(this.file);}catch(error){return (error as {code?:string})?.code==='ENOENT'?{status:'missing'}:{status:'unreadable'};}
    if(!s.isFile()||s.isSymbolicLink())return {status:'unreadable'};
    if(s.size>MAX_USAGE_BYTES)return {status:'damaged'};
    let raw:string|null;try{raw=readPrivate(this.file);}catch{raw=null;}
    if(raw===null)return {status:'unreadable'};
    let parsed:UsageFile|null=null;
    try{parsed=parseUsageFile(JSON.parse(raw));}catch{}
    return parsed?{status:'ok',file:parsed}:{status:'damaged'};
  }
  /**
   * `unreadable` while the ledger cannot be trusted: it cannot be read, it is damaged, or this process moved a damaged
   * one aside and no key was checked since. The runtime's state() then fails closed (an exhausted or capped key must
   * never come back on because one read failed).
   */
  health():'ok'|'unreadable'{
    if(this.wasDamaged)return 'unreadable';
    const r=this.read();
    return r.status==='ok'||r.status==='missing'?'ok':'unreadable';
  }
  /** Never throws and never renames. Anything but a good file reads as an empty ledger (health() says why). */
  snapshot():UsageFile{
    const r=this.read();
    return r.status==='ok'?r.file:fresh(this.now());
  }
  /** The newest day bucket in the file (record() never writes below it), or null. */
  newestDay():string|null{return newest(Object.keys(this.snapshot().days))||null;}
  private async change<T>(update:(f:UsageFile,now:number)=>T):Promise<T>{
    const dir=ensureServiceDir(this.o.appDataDir,this.o.spec.id);
    return withOwnedPortalFileLock(this.file+'.lock',()=>{
      const now=this.now();const r=this.read();
      let f:UsageFile;
      if(r.status==='ok')f=r.file;
      else if(r.status==='missing')f=fresh(now);
      else if(r.status==='damaged'){
        // Read under the lock and still not a usage file: move it aside, start again, and stay unreadable until a check.
        this.wasDamaged=true;
        try{renameSync(this.file,this.file+'.damaged');}catch{}
        f=fresh(now);
      }else throw new ExternalAiFsError();   // never overwrite a ledger that could not be read
      const result=update(f,now);
      f.updatedAt=new Date(now).toISOString();
      externalAiFileIo.write(dir,this.file,JSON.stringify(f));
      return result;
    },{label:'external-ai usage',attempts:50,retryMs:20,deadOwnerRecoveryClass:'manual',canRecoverDeadOwner:()=>false});
  }
  private keyEntry(f:UsageFile,keyId:string):UsageKey{
    return f.keys[keyId]??=({state:'unchecked',until:null,checkedAt:null,months:{}});
  }
  /** Counts every request that was SENT (an unsent one changes nothing). The local day never moves backwards. */
  async record(e:{keyId:string|null; cost:number; sent:boolean; source:string; at?:number}):Promise<void>{
    if(!e.sent)return;
    if(!count(e.cost)||e.keyId!==null&&!KEY_ID.test(e.keyId))return;
    await this.change((f,now)=>{
      const at=e.at??now;
      const day=[localDay(at,this.tz()),newest(Object.keys(f.days))].reduce((a,b)=>b>a?b:a);
      const d=f.days[day]??={calls:0,cost:0};d.calls+=1;d.cost+=e.cost;
      keepNewest(f.days,62);
      if(e.keyId){
        const k=this.keyEntry(f,e.keyId);const m=k.months[utcMonth(at)]??={calls:0,cost:0};m.calls+=1;m.cost+=e.cost;
        keepNewest(k.months,3);
      }
    });
  }
  async markKey(keyId:string,state:ExternalAiKeyState,until:number|null=null):Promise<void>{
    if(!KEY_ID.test(keyId))return;
    await this.change((f,now)=>{
      const k=this.keyEntry(f,keyId);k.state=state;k.until=until;
      if(state!=='unchecked'&&state!=='missing')k.checkedAt=now;
    });
    // A key check settled a key against the provider: the ledger is trusted again after a damaged one was moved aside.
    if(state==='ready'||state==='rejected')this.wasDamaged=false;
  }
  async forgetKey(keyId:string):Promise<void>{await this.change(f=>{delete f.keys[keyId];});}
  /** One token-checked key check; false once this UTC day already had `checksPerDay` (비평 2). */
  async reserveCheck():Promise<boolean>{
    return this.change((f,now)=>{
      const day=utcDay(now);const n=f.checks[day]??0;
      const limit=this.o.spec.limits.checksPerDay;
      if(limit!==null&&n>=limit)return false;
      f.checks[day]=n+1;keepNewest(f.checks,3);return true;
    });
  }
  dayCalls(day:string):number{return this.snapshot().days[day]?.calls??0;}
  today(at=this.now()):Count{
    const f=this.snapshot();const day=[localDay(at,this.tz()),newest(Object.keys(f.days))].reduce((a,b)=>b>a?b:a);
    return f.days[day]??{calls:0,cost:0};
  }
  usedThisMonth(keyId:string,at=this.now()):Count{return this.snapshot().keys[keyId]?.months[utcMonth(at)]??{calls:0,cost:0};}
  keyState(keyId:string):UsageKey|null{return this.snapshot().keys[keyId]??null;}
}

export interface LimiterTicket {settle(sent:boolean):void}
type Window={dayKey:string; day:number; minute:number[]; inFlight:number};
/** Synchronous and in memory: reserve → (send) → settle. The day count is the larger of memory and the file. */
export class ExternalAiLimiter {
  private readonly windows=new Map<string,Window>();
  constructor(private readonly o:{specs:Record<ExternalAiServiceId,ExternalAiServiceSpec>; todayCalls:(service:ExternalAiServiceId,day:string)=>number;
    /** The newest day bucket in the service's file. The limiter counts the same bucket record() writes into. */
    newestDay:(service:ExternalAiServiceId)=>string|null;
    timeZone?:string|(()=>string|undefined)}){}
  private tz(){return typeof this.o.timeZone==='function'?this.o.timeZone():this.o.timeZone;}
  private window(key:string,at:number):Window{
    // record() writes into max(local day, newest file day): after a restart under a time zone further west, a fresh
    // window must read that same bucket, not yesterday's (2026-12-08 review).
    const service=key.split('#')[0] as ExternalAiServiceId;
    const today=[localDay(at,this.tz()),this.o.newestDay(service)??''].reduce((a,b)=>b>a?b:a);
    let w=this.windows.get(key);
    if(!w){w={dayKey:today,day:0,minute:[],inFlight:0};this.windows.set(key,w);}
    // A local day that moves backwards (time zone change) keeps the current count (13-10).
    if(today>w.dayKey){w.dayKey=today;w.day=0;}
    w.minute=w.minute.filter(t=>t>at-60_000);
    return w;
  }
  peek(service:ExternalAiServiceId,at:number):{day:number; inFlight:number}{
    const w=this.window(service,at);w.day=Math.max(w.day,this.o.todayCalls(service,w.dayKey));
    return {day:w.day,inFlight:w.inFlight};
  }
  reserve(service:ExternalAiServiceId,at:number,tag?:string):{ok:true; ticket:LimiterTicket}|{ok:false; code:ExternalAiErrorCode}{
    const limits=this.o.specs[service].limits;
    const budget=tag===undefined?null:limits.budgets.find(b=>b.tag===tag)??null;
    if(tag!==undefined&&!budget)return {ok:false,code:'EXT_AI_REQUEST_INVALID'};
    const w=this.window(service,at);w.day=Math.max(w.day,this.o.todayCalls(service,w.dayKey));
    const t=budget?this.window(`${service}#${budget.tag}`,at):null;
    const reached=(count:number,limit:number|null)=>limit!==null&&count>=limit;
    if(reached(w.inFlight,limits.concurrent)||t&&budget&&reached(t.inFlight,budget.inFlight))return {ok:false,code:'EXT_AI_BUSY'};
    if(reached(w.day+w.inFlight,limits.perDay)||t&&budget&&reached(t.day+t.inFlight,budget.perDay))return {ok:false,code:'EXT_AI_CAP'};
    if(reached(w.minute.length+w.inFlight,limits.perMinute)||t&&budget&&reached(t.minute.length+t.inFlight,budget.perMinute))return {ok:false,code:'EXT_AI_RATE'};
    w.inFlight+=1;if(t)t.inFlight+=1;
    let done=false;
    return {ok:true,ticket:{settle:(sent:boolean)=>{
      if(done)return;done=true;
      w.inFlight-=1;if(t)t.inFlight-=1;
      if(sent){
        w.day+=1;
        if(limits.perMinute!==null)w.minute.push(at);
        if(t&&budget){t.day+=1;if(budget.perMinute!==null)t.minute.push(at);}
      }
    }}};
  }
}
