/**
 * Content-free audit rings for external AI services: per-service `<appData>/external-ai/<service>/audit.jsonl` (512 calls)
 * and the shared `<appData>/external-ai/events.jsonl` (128 switch and key events). Keeping these separate means provider calls
 * never push a switch event out (13-9). Every field is a closed enum, a number or a validated keyId: a query, a URL, a key
 * or any other free string cannot be written. Server-only.
 */
import {lstatSync} from 'node:fs';
import {join} from 'node:path';
import {withOwnedPortalFileLock} from '../portalFileLock';
import {externalAiError} from './errors';
import {checkRootDir,checkServiceDir,ensureRootDir,ensureServiceDir,externalAiFileIo,externalAiRootDir,externalAiServiceDir,readPrivate} from './fsPrivate';
import {EXTERNAL_AI_SERVICES,EXTERNAL_AI_SWITCH_SOURCES,isExternalAiServiceId,type ExternalAiServiceId,type ExternalAiServiceSpec} from './protocol';

export const EXTERNAL_AI_CALL_OUTCOMES=['ok','refused','rejected','exhausted','rate','cap','timeout','aborted','network','too-large','invalid-json','http-error','gate-closed'] as const;
export const EXTERNAL_AI_CALL_SOURCES=['mcp','check','card','voice','browser','helpdesk','effort'] as const;
export const EXTERNAL_AI_MASK_KINDS=['digits','email','phone','path','name','account','url'] as const;
export const EXTERNAL_AI_EVENTS=['on','arm','off','acknowledge','add-key','remove-key','reorder','set-key','key-rejected','key-exhausted','hold'] as const;
export const EXTERNAL_AI_EVENT_SOURCES=[...EXTERNAL_AI_SWITCH_SOURCES,'owner','check','keychain','system'] as const;

export type CallAuditRow={at:string; service:ExternalAiServiceId; op:string; keyId:string|null;
  outcome:typeof EXTERNAL_AI_CALL_OUTCOMES[number]; status:number|null; cost:number|null; ms:number; bytesSent:number;
  masked:Record<string,number>; source:typeof EXTERNAL_AI_CALL_SOURCES[number]; requestIdHash:string|null;
  tag:string|null; extra:Record<string,string|number>};
export type EventAuditRow={at:string; service:ExternalAiServiceId; event:typeof EXTERNAL_AI_EVENTS[number];
  source:typeof EXTERNAL_AI_EVENT_SOURCES[number]; keyId?:string; persisted?:'written'|'removed'|'memory'};

const CALL_RING=512,EVENT_RING=128,MAX_RING_BYTES=1_048_576;
const ISO=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,KEY_ID=/^xk_[0-9a-f]{16}$/;
const CALL_KEYS='at,bytesSent,cost,extra,keyId,masked,ms,op,outcome,requestIdHash,service,source,status,tag';
const plain=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const int=(v:unknown,max:number)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=max;
const has=<T extends string>(list:readonly T[],v:unknown):v is T=>typeof v==='string'&&(list as readonly string[]).includes(v);

export function validCallRow(raw:unknown,specs:Record<ExternalAiServiceId,ExternalAiServiceSpec>=EXTERNAL_AI_SERVICES):CallAuditRow|null{
  if(!plain(raw)||Object.keys(raw).sort().join(',')!==CALL_KEYS)return null;
  const r=raw;
  if(typeof r.at!=='string'||!ISO.test(r.at)||!isExternalAiServiceId(r.service))return null;
  const spec=specs[r.service];
  if(!has([...spec.operations,'check'],r.op)||!(r.keyId===null||typeof r.keyId==='string'&&KEY_ID.test(r.keyId)))return null;
  if(!has(EXTERNAL_AI_CALL_OUTCOMES,r.outcome)||!(r.status===null||int(r.status,599)&&(r.status as number)>=100))return null;
  if(!(r.cost===null||typeof r.cost==='number'&&Number.isFinite(r.cost)&&r.cost>=0&&r.cost<=1e6)||!int(r.ms,600_000)||!int(r.bytesSent,10_000_000))return null;
  if(!plain(r.masked)||Object.entries(r.masked).some(([k,n])=>!has(EXTERNAL_AI_MASK_KINDS,k)||!int(n,10_000)))return null;
  if(!has(EXTERNAL_AI_CALL_SOURCES,r.source)||!(r.requestIdHash===null||typeof r.requestIdHash==='string'&&/^[0-9a-f]{16,64}$/.test(r.requestIdHash)))return null;
  if(!(r.tag===null||spec.limits.budgets.some(b=>b.tag===r.tag)))return null;
  const extra=spec.auditExtra.parse(r.extra);if(!extra)return null;
  return {at:r.at,service:r.service,op:r.op,keyId:r.keyId as string|null,outcome:r.outcome,status:r.status as number|null,cost:r.cost as number|null,ms:r.ms as number,
    bytesSent:r.bytesSent as number,masked:{...r.masked} as Record<string,number>,source:r.source,requestIdHash:r.requestIdHash as string|null,tag:r.tag as string|null,extra};
}
export function validEventRow(raw:unknown):EventAuditRow|null{
  if(!plain(raw))return null;
  const keys=Object.keys(raw);
  if(keys.some(k=>!['at','service','event','source','keyId','persisted'].includes(k)))return null;
  if(typeof raw.at!=='string'||!ISO.test(raw.at)||!isExternalAiServiceId(raw.service)||!has(EXTERNAL_AI_EVENTS,raw.event)||!has(EXTERNAL_AI_EVENT_SOURCES,raw.source))return null;
  if('keyId' in raw&&!(typeof raw.keyId==='string'&&KEY_ID.test(raw.keyId)))return null;
  if('persisted' in raw&&!has(['written','removed','memory'] as const,raw.persisted))return null;
  return {at:raw.at,service:raw.service,event:raw.event,source:raw.source,
    ...('keyId' in raw?{keyId:raw.keyId as string}:{}),...('persisted' in raw?{persisted:raw.persisted as 'written'|'removed'|'memory'}:{})};
}

function readRing<T>(path:string,valid:(v:unknown)=>T|null):T[]{
  try{
    const s=lstatSync(path);if(!s.isFile()||s.isSymbolicLink()||s.size>MAX_RING_BYTES)return [];
    const raw=readPrivate(path);if(raw===null)return [];
    const rows:T[]=[];
    for(const line of raw.split('\n')){if(!line)continue;try{const v=valid(JSON.parse(line));if(v)rows.push(v);}catch{}}
    return rows;
  }catch{return [];}
}

export class ExternalAiAudit {
  private readonly specs:Record<ExternalAiServiceId,ExternalAiServiceSpec>;
  constructor(private readonly o:{appDataDir:string; specs?:Record<ExternalAiServiceId,ExternalAiServiceSpec>}){this.specs=o.specs??EXTERNAL_AI_SERVICES;}
  private async append<T>(dir:string,path:string,row:T,valid:(v:unknown)=>T|null,limit:number){
    await withOwnedPortalFileLock(path+'.lock',()=>{
      const rows=[...readRing(path,valid),row].slice(-limit);
      externalAiFileIo.write(dir,path,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
    },{label:'external-ai audit',attempts:50,retryMs:20,deadOwnerRecoveryClass:'manual',canRecoverDeadOwner:()=>false});
  }
  async call(row:CallAuditRow):Promise<void>{
    const valid=validCallRow(row,this.specs);
    if(!valid)throw externalAiError('EXT_AI_REQUEST_INVALID');
    const dir=ensureServiceDir(this.o.appDataDir,valid.service);
    await this.append(dir,join(dir,'audit.jsonl'),valid,v=>validCallRow(v,this.specs),CALL_RING);
  }
  async event(row:EventAuditRow):Promise<void>{
    const valid=validEventRow(row);
    if(!valid)throw externalAiError('EXT_AI_REQUEST_INVALID');
    const dir=ensureRootDir(this.o.appDataDir);
    await this.append(dir,join(dir,'events.jsonl'),valid,validEventRow,EVENT_RING);
  }
  read(service:ExternalAiServiceId,limit:number):CallAuditRow[]{
    try{if(checkServiceDir(this.o.appDataDir,service)==='missing')return [];}catch{return [];}
    return readRing(join(externalAiServiceDir(this.o.appDataDir,service),'audit.jsonl'),v=>validCallRow(v,this.specs)).slice(-Math.max(0,limit));
  }
  events(limit:number):EventAuditRow[]{
    try{if(checkRootDir(this.o.appDataDir)==='missing')return [];}catch{return [];}
    return readRing(join(externalAiRootDir(this.o.appDataDir),'events.jsonl'),validEventRow).slice(-Math.max(0,limit));
  }
}
