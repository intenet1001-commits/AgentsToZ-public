import {createHash} from 'node:crypto';
import {mkdirSync,readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathEntryExists,readPrivateFileStrict,writePrivateFileAtomically} from './remoteControlHostVault';

/**
 * 이식 영수증 (설계 §3 3단계·8단계, 2단계 구현). One 0600 JSON file per transplant in app-data:
 * `<app-data>/device-transplant/receipts/<transplantId>.json`, with one receipt per backup item (`itemKey`).
 *
 * Provenance lives here, not in ports.json: the backup (`backupId`), the old device (`sourceDeviceId`, seat), the
 * backup item (`itemKey`, the hashed source port ID) and, once step 4 registers it, the new port (`targetPortId`).
 *
 * A receipt never holds this device's paths, a URL or a credential: the target folder is a hash (enough to notice that
 * a resumed run points somewhere else), repositories are `github.com/owner/repo` keys, refs are names and SHAs (a
 * malformed name from the manifest is kept, shortened, only as the backup's own data in a failed check).
 * `record` is an upsert by itemKey and every write is atomic, so a receipt written just before a clone or fetch
 * (status `unknown`) survives an app quit and the next run re-reads instead of cloning again.
 */
export type DeviceTransplantStatus='running'|'complete'|'partial'|'failed';
export type DeviceTransplantItemStatus='done'|'partial'|'skipped'|'failed'|'unknown';
export type DeviceTransplantMode='clone'|'fetch';
/** The last step this item reached. With status `unknown` it tells the next run what may already exist on disk. */
export type DeviceTransplantPhase='checking'|'clone-started'|'cloned'|'fetch-started'|'fetched'|'refs-written'|'checked-out'|'verified';

/** One ref the transplant made or found, compared with the backup. `actual` is what `rev-parse` read afterwards. */
export interface DeviceTransplantRefCheck {
  kind:'branch'|'restore'|'wip';
  /** The branch name in the backup (or the worktree branch for a WIP). */
  name:string;
  /** The local ref that holds the backup's commit: refs/heads/<name>, a restore branch or a WIP branch. */
  ref:string;
  expected:string;actual:string|null;ok:boolean;code:string|null;
}
export interface DeviceTransplantReceipt {
  itemKey:string;name:string;repoKey:string|null;
  /** sha256 of the resolved target folder; never the path itself. */
  folderHash:string;
  status:DeviceTransplantItemStatus;code:string|null;
  mode:DeviceTransplantMode|null;phase:DeviceTransplantPhase;
  checks:DeviceTransplantRefCheck[];
  /** Clone only: what HEAD should be (the old device's current branch, or a detached commit) and whether it is. */
  head:{branch:string|null;expected:string|null;actual:string|null;ok:boolean;code:string|null}|null;
  createdBranches:number;restoreBranches:number;wipBranches:number;
  startedAt:string;updatedAt:string;verifiedAt:string|null;
  targetPortId:string|null;
  truncated:boolean;
  /** Steps 4–5 after the item is done: what became of its project entry and its long-term memory. Absent until then. */
  registration?:DeviceTransplantRegistration|null;
}
export type DeviceTransplantPortState='created'|'existing'|'failed';
/** `linked`: config made from the manifest (pull next). `tracked`: the clone already carries it. `existing-repository`: left alone. */
export type DeviceTransplantMemoryState='linked'|'tracked'|'other'|'none'|'existing-repository'|'failed';
export interface DeviceTransplantRegistration {port:DeviceTransplantPortState;memory:DeviceTransplantMemoryState;at:string}
export interface DeviceTransplantRecord {
  version:1;transplantId:string;backupId:string;sourceDeviceId:string|null;sourceSeat:string;
  createdAt:string;updatedAt:string;finishedAt:string|null;status:DeviceTransplantStatus;
  items:DeviceTransplantReceipt[];
}
export interface DeviceTransplantSummary {transplantId:string;backupId:string;sourceSeat:string;createdAt:string;finishedAt:string|null;status:DeviceTransplantStatus;itemCount:number;counts:Record<DeviceTransplantItemStatus,number>}

export const DEVICE_TRANSPLANT_MAX_ITEMS=256;
export const DEVICE_TRANSPLANT_RECEIPT_MAX_BYTES=64*1024;
const RECORD_MAX_BYTES=DEVICE_TRANSPLANT_MAX_ITEMS*DEVICE_TRANSPLANT_RECEIPT_MAX_BYTES+64*1024;
const MAX_CHECKS=512,LIST_MAX=64;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ITEM_KEY=/^[0-9a-f]{64}$/;
const ITEM_STATUSES:readonly DeviceTransplantItemStatus[]=['done','partial','skipped','failed','unknown'];

export class DeviceTransplantReceiptError extends Error {constructor(readonly code:string,message:string){super(message);this.name='DeviceTransplantReceiptError';}}

/** The folder as a receipt records it: a hash of the resolved absolute path. */
export function deviceTransplantFolderHash(folderPath:string):string{
  return createHash('sha256').update('agentstoz-device-transplant-folder\0'+resolve(folderPath)).digest('hex');
}

/**
 * A clone this engine started and has not finished (any status but `done`): when its folder still holds only `.git` and
 * no index, the next run continues that clone. Without such a receipt the same folder is someone else's and is left alone.
 */
export function isUnfinishedTransplantClone(receipt:DeviceTransplantReceipt|null|undefined,folderHash:string):boolean{
  return !!receipt&&receipt.folderHash===folderHash&&receipt.mode==='clone'&&receipt.status!=='done';
}

/** Keep one receipt within 64KB by shortening its check list; the receipt says it was shortened. */
export function boundTransplantReceipt(receipt:DeviceTransplantReceipt):DeviceTransplantReceipt{
  const size=(v:unknown)=>Buffer.byteLength(JSON.stringify(v),'utf8');
  let out:DeviceTransplantReceipt={...receipt,checks:receipt.checks.slice(0,MAX_CHECKS),truncated:receipt.truncated||receipt.checks.length>MAX_CHECKS};
  while(size(out)>DEVICE_TRANSPLANT_RECEIPT_MAX_BYTES&&out.checks.length)out={...out,checks:out.checks.slice(0,Math.floor(out.checks.length/2)),truncated:true};
  if(size(out)>DEVICE_TRANSPLANT_RECEIPT_MAX_BYTES)throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_RECEIPT_TOO_LARGE','이식 영수증이 너무 큽니다.');
  return out;
}

function validReceipt(value:unknown):value is DeviceTransplantReceipt{
  const r=value as DeviceTransplantReceipt;
  return !!r&&typeof r==='object'&&typeof r.itemKey==='string'&&ITEM_KEY.test(r.itemKey)&&typeof r.folderHash==='string'
    &&ITEM_STATUSES.includes(r.status)&&Array.isArray(r.checks)&&typeof r.phase==='string';
}
function validRecord(value:unknown):value is DeviceTransplantRecord{
  const m=value as DeviceTransplantRecord;
  return !!m&&typeof m==='object'&&m.version===1&&typeof m.transplantId==='string'&&UUID.test(m.transplantId)&&typeof m.backupId==='string'&&UUID.test(m.backupId)
    &&['running','complete','partial','failed'].includes(m.status)&&typeof m.createdAt==='string'&&typeof m.sourceSeat==='string'
    &&Array.isArray(m.items)&&m.items.length<=DEVICE_TRANSPLANT_MAX_ITEMS&&m.items.every(validReceipt);
}

export class DeviceTransplantReceiptStore {
  readonly dir:string;
  private queue=new Map<string,Promise<unknown>>();
  constructor(appDataDir:string){this.dir=join(appDataDir,'device-transplant','receipts');}
  private file(transplantId:string){
    if(!UUID.test(transplantId))throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_ID_INVALID','이식 ID를 확인하세요.');
    return join(this.dir,`${transplantId}.json`);
  }
  /** One writer per transplant inside this process; the next change waits for the previous one. */
  private serial<T>(transplantId:string,work:()=>T|Promise<T>):Promise<T>{
    const previous=this.queue.get(transplantId)??Promise.resolve();
    const next=previous.catch(()=>{}).then(work);
    this.queue.set(transplantId,next);
    void next.catch(()=>{}).finally(()=>{if(this.queue.get(transplantId)===next)this.queue.delete(transplantId);});
    return next;
  }
  private write(record:DeviceTransplantRecord){
    const body=JSON.stringify(record);
    if(Buffer.byteLength(body,'utf8')>RECORD_MAX_BYTES)throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_RECORD_TOO_LARGE','이식 기록이 너무 큽니다.');
    mkdirSync(this.dir,{recursive:true,mode:0o700});
    writePrivateFileAtomically(this.dir,this.file(record.transplantId),body);
  }
  read(transplantId:string):DeviceTransplantRecord|null{
    const file=this.file(transplantId),raw=readPrivateFileStrict(file);
    if(raw===null){if(pathEntryExists(file))throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_RECORD_UNREADABLE','이식 기록을 읽지 못했습니다.');return null;}
    let parsed:unknown;try{parsed=JSON.parse(raw);}catch{throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_RECORD_UNREADABLE','이식 기록의 형식을 확인하세요.');}
    if(!validRecord(parsed)||parsed.transplantId!==transplantId)throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_RECORD_UNREADABLE','이식 기록의 형식을 확인하세요.');
    return parsed;
  }
  /** The receipt one item got in this transplant, or null. */
  receipt(transplantId:string,itemKey:string):DeviceTransplantReceipt|null{
    return this.read(transplantId)?.items.find(i=>i.itemKey===itemKey)??null;
  }
  /** A new transplant of one backup. Refuses an ID that is already used. */
  create(input:{transplantId:string;backupId:string;sourceDeviceId:string|null;sourceSeat:string;createdAt:string}):Promise<DeviceTransplantRecord>{
    return this.serial(input.transplantId,()=>{
      if(this.read(input.transplantId))throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_EXISTS','같은 이식 ID의 기록이 이미 있습니다.');
      const record:DeviceTransplantRecord={version:1,transplantId:input.transplantId,backupId:input.backupId,sourceDeviceId:input.sourceDeviceId,sourceSeat:input.sourceSeat,
        createdAt:input.createdAt,updatedAt:input.createdAt,finishedAt:null,status:'running',items:[]};
      if(!validRecord(record))throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_RECORD_INVALID','이식 기록의 형식을 확인하세요.');
      this.write(record);return record;
    });
  }
  /** A resumed transplant is running again until it finishes. It must be of the same backup. */
  reopen(transplantId:string,backupId:string,now:string):Promise<DeviceTransplantRecord>{
    return this.serial(transplantId,()=>{
      const current=this.read(transplantId);
      if(!current)throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_NOT_FOUND','이식 기록이 없습니다.');
      if(current.backupId!==backupId)throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_BACKUP_MISMATCH','이어서 실행할 이식의 백업이 다릅니다.');
      const next={...current,status:'running' as const,finishedAt:null,updatedAt:now};this.write(next);return next;
    });
  }
  /** Upsert by itemKey. Recording the same item twice leaves one receipt with the latest content. */
  record(transplantId:string,receipt:DeviceTransplantReceipt):Promise<DeviceTransplantRecord>{
    return this.serial(transplantId,()=>{
      const current=this.read(transplantId);
      if(!current)throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_NOT_FOUND','이식 기록이 없습니다.');
      if(!validReceipt(receipt))throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_RECEIPT_INVALID','이식 영수증의 형식을 확인하세요.');
      const bounded=boundTransplantReceipt(receipt),index=current.items.findIndex(i=>i.itemKey===receipt.itemKey);
      if(index<0&&current.items.length>=DEVICE_TRANSPLANT_MAX_ITEMS)throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_TOO_MANY_ITEMS','한 번에 옮길 수 있는 프로젝트 수(256개)를 넘었습니다.');
      const items=index<0?[...current.items,bounded]:current.items.map((v,i)=>i===index?bounded:v);
      const next={...current,items,updatedAt:receipt.updatedAt};this.write(next);return next;
    });
  }
  /** Step 4 (프로젝트 등록) links the new port to its receipt. Only a finished item can be linked. */
  setTargetPort(transplantId:string,itemKey:string,portId:string,now:string):Promise<DeviceTransplantRecord>{
    return this.serial(transplantId,()=>{
      const current=this.read(transplantId);
      if(!current)throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_NOT_FOUND','이식 기록이 없습니다.');
      if(!portId||portId.length>200||/[\0\r\n]/.test(portId))throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_PORT_INVALID','프로젝트 ID를 확인하세요.');
      const index=current.items.findIndex(i=>i.itemKey===itemKey);
      if(index<0)throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_ITEM_NOT_FOUND','이식 영수증이 없습니다.');
      if(current.items[index]!.status!=='done'&&current.items[index]!.status!=='partial')throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_ITEM_NOT_FINISHED','아직 옮기지 못한 프로젝트입니다.');
      const items=current.items.map((v,i)=>i===index?{...v,targetPortId:portId,updatedAt:now}:v);
      const next={...current,items,updatedAt:now};this.write(next);return next;
    });
  }
  /**
   * Steps 4–5 for one finished item: its project entry (`portId` when there is one) and its memory link. Only a `done` or
   * `partial` item is registered; the receipt's own transplant result is never changed here.
   */
  setRegistration(transplantId:string,itemKey:string,input:{portId:string|null;port:DeviceTransplantPortState;memory:DeviceTransplantMemoryState},now:string):Promise<DeviceTransplantRecord>{
    return this.serial(transplantId,()=>{
      const current=this.read(transplantId);
      if(!current)throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_NOT_FOUND','이식 기록이 없습니다.');
      if(input.portId!==null&&(!input.portId||input.portId.length>200||/[\0\r\n]/.test(input.portId)))throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_PORT_INVALID','프로젝트 ID를 확인하세요.');
      if(!(['created','existing','failed'] as const).includes(input.port)||!(['linked','tracked','other','none','existing-repository','failed'] as const).includes(input.memory))
        throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_REGISTRATION_INVALID','등록 결과의 형식을 확인하세요.');
      const index=current.items.findIndex(i=>i.itemKey===itemKey);
      if(index<0)throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_ITEM_NOT_FOUND','이식 영수증이 없습니다.');
      if(current.items[index]!.status!=='done'&&current.items[index]!.status!=='partial')throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_ITEM_NOT_FINISHED','아직 옮기지 못한 프로젝트입니다.');
      const registration:DeviceTransplantRegistration={port:input.port,memory:input.memory,at:now};
      const items=current.items.map((v,i)=>i===index?{...v,targetPortId:input.portId??v.targetPortId,registration,updatedAt:now}:v);
      const next={...current,items,updatedAt:now};this.write(next);return next;
    });
  }
  finish(transplantId:string,status:Exclude<DeviceTransplantStatus,'running'>,finishedAt:string):Promise<DeviceTransplantRecord>{
    return this.serial(transplantId,()=>{
      const current=this.read(transplantId);
      if(!current)throw new DeviceTransplantReceiptError('DEVICE_TRANSPLANT_NOT_FOUND','이식 기록이 없습니다.');
      const next={...current,status,finishedAt,updatedAt:finishedAt};this.write(next);return next;
    });
  }
  private names():string[]{
    try{return readdirSync(this.dir).filter(n=>/^[0-9a-f-]{36}\.json$/.test(n)).slice(0,512);}catch{return [];}
  }
  /** Whether any transplant's receipt says this engine began a clone into this folder and did not finish it. */
  unfinishedCloneAt(folderHash:string):boolean{
    for(const name of this.names()){
      try{if(this.read(name.slice(0,-5))?.items.some(i=>isUnfinishedTransplantClone(i,folderHash)))return true;}
      catch{/* an unreadable record proves nothing */}
    }
    return false;
  }
  list(limit=20):DeviceTransplantSummary[]{
    const names=this.names();
    const out:DeviceTransplantSummary[]=[];
    for(const name of names){
      try{
        const m=this.read(name.slice(0,-5));if(!m)continue;
        const counts={done:0,partial:0,skipped:0,failed:0,unknown:0};for(const item of m.items)counts[item.status]++;
        out.push({transplantId:m.transplantId,backupId:m.backupId,sourceSeat:m.sourceSeat,createdAt:m.createdAt,finishedAt:m.finishedAt,status:m.status,itemCount:m.items.length,counts});
      }catch{/* an unreadable file is not listed; read() names it when asked directly */}
    }
    return out.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,Math.max(1,Math.min(limit,LIST_MAX)));
  }
}
