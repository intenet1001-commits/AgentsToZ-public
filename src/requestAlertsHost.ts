import {createHash} from 'node:crypto';
import {existsSync, mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {readLocalMetadataFile} from './localMetadataFile';
import {LADDER_STEPS, LADDER_WATCH_LIMIT, stepRequestLadderAlerts, watchRequestLadder, type LadderAlertMemory, type LadderStep} from './requestLadder';
import type {RequestAlertsRequest, RequestAlertsResult, RequestAlertsWatch} from './requestAlerts';
import {durableWrite, ownedDirectory} from './weeklyUsagePushHost';
import {workroomPushLabel, type WorkroomPushHandoff} from './workroomPush';
import type {WeeklyUsagePushScreen} from './weeklyUsagePush';

/**
 * The Mac side of 「진행 알림」 (src/requestAlerts.ts). It keeps the watches phones registered, reads each one's step every
 * REQUEST_ALERTS_TICK_MS while any exist, runs the one alert decision (`stepRequestLadderAlerts`), and hands each alert to
 * the **existing** Workroom push outbox (src/workroomPushHost.ts `handOff` → AgentsToZ Screen → screen-push → APNs) as a
 * `needs-answer` / `turn-finished` notice. So no new push kind, relay change or migration: the banner reads
 * 「워크룸 · <기기·봇 이름>」 / 「‘<Mac>’ · 답이 필요합니다」·「… 작업이 끝났습니다」, and its session hash names no Workroom
 * session (a tap opens nothing and says so — docs/claude/workroom.md 「휴대폰 탭」).
 *
 * The memory is stored durably **before** a notice is handed over; a failed store hands nothing over, and a failed hand-off
 * is never retried (the same rule as Workroom push). `<appData>/request-push/watches.json`, 0600 in a 0700 folder.
 */
export const REQUEST_ALERTS_FILE='watches.json';
export const REQUEST_ALERTS_TICK_MS=5_000;
export const REQUEST_ALERTS_SESSION_DOMAIN='agentstoz request ladder push v1\n';
const REFUSAL='진행 알림 폴더의 안전성을 확인하지 못했습니다.';

interface StoredWatch {key:string;device:string;owner:string;watch:RequestAlertsWatch;label:string}
interface Stored {version:1;watches:StoredWatch[];memory:LadderAlertMemory}

export function requestAlertsKey(watch:RequestAlertsWatch):string{
  return watch.kind==='room'?`room:${watch.id}`:`bot:${watch.botId}:${watch.conversationId}`;
}
/** The 16-byte hex the notice carries in place of a Workroom session hash; it can never equal one (other domain). */
export function requestAlertsSession(key:string):string{
  return createHash('sha256').update(REQUEST_ALERTS_SESSION_DOMAIN+key,'utf8').digest('hex').slice(0,32);
}

export class RequestAlertsHost {
  private queue:Promise<unknown>=Promise.resolve();
  private timer:ReturnType<typeof setInterval>|null=null;
  private ticking=false;
  private cached:Stored|null=null;
  constructor(private readonly deps:{
    /** `<appData>/request-push`. */
    root:string;
    now?:()=>number;
    /** The step of one watched request now, or null when it cannot be read (kept, read again next tick). */
    read(watch:RequestAlertsWatch,owner:string):Promise<{step:LadderStep;at:number}|null>;
    /** A short name for the banner (the device or the bot); null means none. */
    label(watch:RequestAlertsWatch,owner:string):Promise<string|null>;
    /** Hands one notice to the Workroom push outbox. Called after the memory is stored. */
    deliver(handoff:WorkroomPushHandoff):void;
    screen():WeeklyUsagePushScreen;
    log?:(message:string)=>void;
  }){}

  private now(){return this.deps.now?.()??Date.now();}
  private serial<T>(task:()=>T|Promise<T>):Promise<T>{
    const run=this.queue.then(task,task);
    this.queue=run.then(()=>undefined,()=>undefined);
    return run;
  }

  /** Missing or damaged is no watches: a damaged file never makes notices. */
  private read():Stored{
    if(this.cached)return this.cached;
    const empty:Stored={version:1,watches:[],memory:{}};
    const text=readLocalMetadataFile(join(this.deps.root,REQUEST_ALERTS_FILE),65536);
    if(text===null)return this.cached=empty;
    try{
      const value=JSON.parse(text);
      if(!value||value.version!==1||!Array.isArray(value.watches)||!value.memory||typeof value.memory!=='object'||Array.isArray(value.memory))return this.cached=empty;
      const memory:LadderAlertMemory={};
      for(const [key,m] of Object.entries(value.memory as Record<string,any>)){
        if(m&&Number.isSafeInteger(m.since)&&Number.isSafeInteger(m.needs)&&(m.last===null||LADDER_STEPS.includes(m.last)))memory[key]={since:m.since,last:m.last,needs:m.needs};
      }
      const watches=(value.watches as StoredWatch[]).filter(w=>w&&typeof w.key==='string'&&memory[w.key]&&typeof w.device==='string'&&typeof w.owner==='string'
        &&typeof w.label==='string'&&w.watch&&(w.watch.kind==='room'||w.watch.kind==='bot')&&requestAlertsKey(w.watch)===w.key).slice(-LADDER_WATCH_LIMIT);
      return this.cached={version:1,watches,memory:Object.fromEntries(watches.map(w=>[w.key,memory[w.key]!]))};
    }catch{return this.cached=empty;}
  }
  private write(stored:Stored):void{
    if(!existsSync(this.deps.root))mkdirSync(this.deps.root,{mode:0o700});
    ownedDirectory(this.deps.root,REFUSAL);
    durableWrite(this.deps.root,REQUEST_ALERTS_FILE,JSON.stringify(stored));
    this.cached=stored;
  }

  private answer(stored:Stored,device:string):RequestAlertsResult{
    const screen=this.deps.screen();
    return {watching:stored.watches.filter(w=>w.device===device).length,screen:screen.state,devices:screen.state==='missing'?0:screen.devices};
  }

  /** `request.alerts` from a phone: add one watch, or drop every watch this phone registered. */
  handle(request:RequestAlertsRequest,owner:string):Promise<RequestAlertsResult>{
    return this.serial(async()=>{
      const stored=this.read();
      if(request.off){
        const watches=stored.watches.filter(w=>w.device!==request.device);
        const next:Stored={version:1,watches,memory:Object.fromEntries(watches.map(w=>[w.key,stored.memory[w.key]!]))};
        if(watches.length!==stored.watches.length)this.write(next);
        return this.answer(next,request.device);
      }
      const watch=request.watch!,key=requestAlertsKey(watch);
      if(stored.watches.some(w=>w.key===key&&w.device===request.device))return this.answer(stored,request.device);
      let label='';
      try{label=workroomPushLabel(await this.deps.label(watch,owner));}catch{label='';}
      const memory=watchRequestLadder(stored.memory,key,this.now());
      const watches=[...stored.watches.filter(w=>w.key!==key),{key,device:request.device,owner,watch,label}].filter(w=>memory[w.key]);
      const next:Stored={version:1,watches,memory:Object.fromEntries(watches.map(w=>[w.key,memory[w.key]!]))};
      this.write(next);
      this.ensureTimer();
      return this.answer(next,request.device);
    });
  }

  /** One round: read every watch, decide, store, then hand over. Returns what was handed over (tests). */
  poll():Promise<WorkroomPushHandoff[]>{
    return this.serial(async()=>{
      const stored=this.read();
      if(!stored.watches.length)return [];
      const observations:{id:string;step:LadderStep;at:number}[]=[];
      for(const w of stored.watches){
        try{const seen=await this.deps.read(w.watch,w.owner);if(seen)observations.push({id:w.key,...seen});}
        catch(error){this.deps.log?.(`[request-alerts] read failed: ${error instanceof Error?error.message:String(error)}`);}
      }
      const now=this.now();
      const {memory,alerts}=stepRequestLadderAlerts(stored.memory,observations,now);
      const watches=stored.watches.filter(w=>memory[w.key]);
      const next:Stored={version:1,watches,memory};
      if(JSON.stringify(next)!==JSON.stringify(stored)){
        try{this.write(next);}
        catch(error){this.deps.log?.(`[request-alerts] not stored: ${error instanceof Error?error.message:String(error)}`);return [];}
      }
      const labels=new Map(stored.watches.map(w=>[w.key,w.label]));
      const handed:WorkroomPushHandoff[]=[];
      for(const alert of alerts){
        const handoff:WorkroomPushHandoff={version:1,kind:alert.kind==='needs-person'?'needs-answer':'turn-finished',
          session:requestAlertsSession(alert.id),turn:alert.count,label:labels.get(alert.id)??'',observedAt:alert.at};
        try{this.deps.deliver(handoff);handed.push(handoff);}
        catch(error){this.deps.log?.(`[request-alerts] not handed over: ${error instanceof Error?error.message:String(error)}`);}
      }
      return handed;
    });
  }

  private ensureTimer():void{
    if(this.timer)return;
    this.timer=setInterval(()=>{
      if(this.ticking)return;
      this.ticking=true;
      void this.poll().catch(()=>[]).then(()=>{if(!this.read().watches.length)this.stop();}).finally(()=>{this.ticking=false;});
    },REQUEST_ALERTS_TICK_MS);
    (this.timer as {unref?:()=>void}).unref?.();
  }
  /** Resumes reading after a restart when watches were stored. */
  start():void{if(this.read().watches.length)this.ensureTimer();}
  stop():void{if(this.timer)clearInterval(this.timer);this.timer=null;}
}
