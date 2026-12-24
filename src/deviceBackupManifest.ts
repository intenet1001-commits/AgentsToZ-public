import {mkdirSync,readdirSync,readSync} from 'node:fs';
import {join} from 'node:path';
import {withLocalRegularFile} from './localMetadataFile';
import {pathEntryExists,readPrivateFileStrict,writePrivateFileAtomically} from './remoteControlHostVault';

/**
 * 기기 백업 매니페스트 — local copy in app-data (설계 §2.6; 1b moves it to Supabase after the owner approves the DDL).
 *
 * One 0600 JSON file per backup: `<app-data>/device-backup/manifests/<backupId>.json`. It never holds an absolute path,
 * a remote URL with credentials, file contents or a secret: roots are names, folders are '/'-separated relative paths,
 * repositories are `github.com/owner/repo` keys, secret files are names, a blocked repository lists file names only.
 * `recordItem` is an upsert by itemKey, so re-sending one item leaves the same manifest (idempotent).
 */
export type DeviceBackupStatus='running'|'complete'|'partial'|'failed';
export type DeviceBackupItemStatus='pushed'|'skipped'|'failed'|'unknown';

export interface DeviceBackupManifestRef {ref:string;sha:string}
export interface DeviceBackupManifestItem {
  itemKey:string;name:string;memoryId:string|null;rootKey:string|null;relPath:string|null;
  repoKey:string|null;visibility:'PRIVATE'|'PUBLIC'|'LOCAL'|null;repositoryId:string|null;
  defaultBranch:string|null;currentBranch:string|null;
  branches:{name:string;sha:string;upstream:string|null;ahead:number|null;ref:string}[];
  worktrees:{key:string;relPath:string|null;branch:string|null;head:string|null;detachedRef:string|null;wipRef:string|null;wip:string|null;index:string|null;wipSkipped:string|null}[];
  wip:{included:boolean;skipped:string|null};
  ignoredSecretNames:string[];
  lfs:boolean;submodules:string[];filters:boolean;
  memory:{tracking:'tracked'|'untracked'|'ignored'|'absent'};
  identity:'person'|'fallback'|null;
  authorWarning:string|null;
  /** File names that blocked this repository (secret rule name or size), never contents. */
  blockedFiles:{path:string;reason:string}[];
  result:{status:DeviceBackupItemStatus;code:string|null;verifiedAt:string|null};
  truncated:boolean;
  /** Branches and detached heads not sent because the repository is public and the remote does not have them yet. */
  publicWithheld?:number;
}
export interface DeviceBackupManifest {
  version:1;backupId:string;profileId:string|null;sourceDeviceId:string|null;seat:string;
  platform:string;appBuild:number|null;createdAt:string;finishedAt:string|null;
  status:DeviceBackupStatus;planHash:string;refPrefix:string;
  roots:{rootKey:string;name:string}[];
  items:DeviceBackupManifestItem[];
  checklist:string[];
}
export interface DeviceBackupManifestSummary {backupId:string;seat:string;createdAt:string;finishedAt:string|null;status:DeviceBackupStatus;itemCount:number;counts:Record<DeviceBackupItemStatus,number>}

export const DEVICE_BACKUP_MAX_ITEMS=256;
export const DEVICE_BACKUP_ITEM_MAX_BYTES=64*1024;
const MANIFEST_MAX_BYTES=DEVICE_BACKUP_MAX_ITEMS*DEVICE_BACKUP_ITEM_MAX_BYTES+256*1024;
const LIST_MAX=64;
const HISTORY_HEADER_BYTES=2048;
const CREATED_AT_FIELD=/"createdAt"\s*:\s*"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)"/;
const compareHistory=(a:{backupId:string;createdAt:string},b:{backupId:string;createdAt:string})=>
  Date.parse(b.createdAt)-Date.parse(a.createdAt)||b.backupId.localeCompare(a.backupId);
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class DeviceBackupManifestError extends Error {constructor(readonly code:string,message:string){super(message);this.name='DeviceBackupManifestError';}}

/** Keep one item within 64KB by shortening its lists. The item says it was shortened. */
export function boundManifestItem(item:DeviceBackupManifestItem):DeviceBackupManifestItem{
  const size=(v:unknown)=>Buffer.byteLength(JSON.stringify(v),'utf8');
  let out:DeviceBackupManifestItem={...item,ignoredSecretNames:item.ignoredSecretNames.slice(0,64),blockedFiles:item.blockedFiles.slice(0,32),
    submodules:item.submodules.slice(0,32),worktrees:item.worktrees.slice(0,16),branches:item.branches.slice(0,256)};
  out.truncated=item.truncated||out.ignoredSecretNames.length<item.ignoredSecretNames.length||out.blockedFiles.length<item.blockedFiles.length
    ||out.submodules.length<item.submodules.length||out.worktrees.length<item.worktrees.length||out.branches.length<item.branches.length;
  while(size(out)>DEVICE_BACKUP_ITEM_MAX_BYTES&&out.branches.length){out={...out,branches:out.branches.slice(0,Math.floor(out.branches.length/2)),truncated:true};}
  if(size(out)>DEVICE_BACKUP_ITEM_MAX_BYTES)throw new DeviceBackupManifestError('DEVICE_BACKUP_ITEM_TOO_LARGE','백업 항목 기록이 너무 큽니다.');
  return out;
}

function validManifest(value:unknown):value is DeviceBackupManifest{
  const m=value as DeviceBackupManifest;
  return !!m&&typeof m==='object'&&m.version===1&&typeof m.backupId==='string'&&UUID.test(m.backupId)&&Array.isArray(m.items)&&m.items.length<=DEVICE_BACKUP_MAX_ITEMS
    &&['running','complete','partial','failed'].includes(m.status)&&typeof m.refPrefix==='string'&&typeof m.createdAt==='string'&&Array.isArray(m.roots)&&Array.isArray(m.checklist);
}

export class DeviceBackupManifestStore {
  readonly dir:string;
  private queue=new Map<string,Promise<unknown>>();
  constructor(appDataDir:string){this.dir=join(appDataDir,'device-backup','manifests');}
  private file(backupId:string){
    if(!UUID.test(backupId))throw new DeviceBackupManifestError('DEVICE_BACKUP_ID_INVALID','백업 ID를 확인하세요.');
    return join(this.dir,`${backupId}.json`);
  }
  /** One writer per backup inside this process; the next change waits for the previous one. */
  private serial<T>(backupId:string,work:()=>T|Promise<T>):Promise<T>{
    const previous=this.queue.get(backupId)??Promise.resolve();
    const next=previous.catch(()=>{}).then(work);
    this.queue.set(backupId,next);
    void next.catch(()=>{}).finally(()=>{if(this.queue.get(backupId)===next)this.queue.delete(backupId);});
    return next;
  }
  private write(manifest:DeviceBackupManifest){
    const body=JSON.stringify(manifest);
    if(Buffer.byteLength(body,'utf8')>MANIFEST_MAX_BYTES)throw new DeviceBackupManifestError('DEVICE_BACKUP_MANIFEST_TOO_LARGE','백업 기록이 너무 큽니다.');
    mkdirSync(this.dir,{recursive:true,mode:0o700});
    writePrivateFileAtomically(this.dir,this.file(manifest.backupId),body);
  }
  read(backupId:string):DeviceBackupManifest|null{
    const file=this.file(backupId),raw=readPrivateFileStrict(file);
    if(raw===null){if(pathEntryExists(file))throw new DeviceBackupManifestError('DEVICE_BACKUP_MANIFEST_UNREADABLE','백업 기록을 읽지 못했습니다.');return null;}
    let parsed:unknown;try{parsed=JSON.parse(raw);}catch{throw new DeviceBackupManifestError('DEVICE_BACKUP_MANIFEST_UNREADABLE','백업 기록의 형식을 확인하세요.');}
    if(!validManifest(parsed)||parsed.backupId!==backupId)throw new DeviceBackupManifestError('DEVICE_BACKUP_MANIFEST_UNREADABLE','백업 기록의 형식을 확인하세요.');
    return parsed;
  }
  create(manifest:DeviceBackupManifest):Promise<DeviceBackupManifest>{
    return this.serial(manifest.backupId,()=>{
      if(this.read(manifest.backupId))throw new DeviceBackupManifestError('DEVICE_BACKUP_EXISTS','같은 백업 ID의 기록이 이미 있습니다.');
      if(!validManifest(manifest))throw new DeviceBackupManifestError('DEVICE_BACKUP_MANIFEST_INVALID','백업 기록의 형식을 확인하세요.');
      this.write(manifest);return manifest;
    });
  }
  /** Upsert by itemKey. Recording the same item twice leaves one row with the latest content. */
  recordItem(backupId:string,item:DeviceBackupManifestItem):Promise<DeviceBackupManifest>{
    return this.serial(backupId,()=>{
      const current=this.read(backupId);
      if(!current)throw new DeviceBackupManifestError('DEVICE_BACKUP_NOT_FOUND','백업 기록이 없습니다.');
      const bounded=boundManifestItem(item),index=current.items.findIndex(i=>i.itemKey===item.itemKey);
      if(index<0&&current.items.length>=DEVICE_BACKUP_MAX_ITEMS)throw new DeviceBackupManifestError('DEVICE_BACKUP_TOO_MANY_ITEMS','한 백업에 담을 수 있는 프로젝트 수(256개)를 넘었습니다.');
      const items=index<0?[...current.items,bounded]:current.items.map((v,i)=>i===index?bounded:v);
      const next={...current,items};this.write(next);return next;
    });
  }
  finish(backupId:string,status:Exclude<DeviceBackupStatus,'running'>,finishedAt:string,checklist?:string[]):Promise<DeviceBackupManifest>{
    return this.serial(backupId,()=>{
      const current=this.read(backupId);
      if(!current)throw new DeviceBackupManifestError('DEVICE_BACKUP_NOT_FOUND','백업 기록이 없습니다.');
      const next={...current,status,finishedAt,...(checklist?{checklist:checklist.slice(0,64)}:{})};this.write(next);return next;
    });
  }
  /** A resumed backup is running again until it finishes. */
  reopen(backupId:string):Promise<DeviceBackupManifest>{
    return this.serial(backupId,()=>{
      const current=this.read(backupId);
      if(!current)throw new DeviceBackupManifestError('DEVICE_BACKUP_NOT_FOUND','백업 기록이 없습니다.');
      const next={...current,status:'running' as const,finishedAt:null};this.write(next);return next;
    });
  }
  list(limit=20):DeviceBackupManifestSummary[]{return this.listPage(limit).backups;}

  /** Read the date from the fixed header first, then load only the manifests in this page. */
  listPage(limit=20,before?:string):{backups:DeviceBackupManifestSummary[];nextBefore:string|null}{
    const backups:DeviceBackupManifestSummary[]=[];
    let names:string[];
    try{names=readdirSync(this.dir);}catch{return {backups,nextBefore:null};}
    const boundary=before?this.read(before):null;
    if(before&&!boundary)return {backups,nextBefore:null};
    const candidates=names.flatMap(name=>{
      const backupId=name.slice(0,-5);
      if(!name.endsWith('.json')||!UUID.test(backupId))return [];
      const createdAt=withLocalRegularFile(this.file(backupId),(fd,info)=>{
        if(info.nlink!==1||(process.platform!=='win32'&&(info.mode&0o077)!==0))return null;
        const buffer=Buffer.alloc(HISTORY_HEADER_BYTES);
        return CREATED_AT_FIELD.exec(buffer.subarray(0,readSync(fd,buffer,0,buffer.length,0)).toString('utf8'))?.[1]??null;
      });
      if(!createdAt)return [];
      const candidate={backupId,createdAt};
      return !boundary||compareHistory(candidate,boundary)>0?[candidate]:[];
    }).sort(compareHistory);
    const pageLength=Math.max(1,Math.min(limit,LIST_MAX));
    for(const candidate of candidates){
      try{
        const m=this.read(candidate.backupId);if(!m||m.createdAt!==candidate.createdAt)continue;
        if(backups.length===pageLength)return {backups,nextBefore:backups[backups.length-1]!.backupId};
        const counts={pushed:0,skipped:0,failed:0,unknown:0};for(const item of m.items)counts[item.result.status]++;
        backups.push({backupId:m.backupId,seat:m.seat,createdAt:m.createdAt,finishedAt:m.finishedAt,status:m.status,itemCount:m.items.length,counts});
      }catch{/* an unreadable file is not listed; read() names it when asked directly */}
    }
    return {backups,nextBefore:null};
  }
}
