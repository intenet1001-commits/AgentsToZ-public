import {createHash,randomUUID} from 'node:crypto';
import {existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {localManagedJson} from './localManagedJson';
import {DEVICE_KEY_BACKUP_SOURCE_IDS,deviceKeyImportChoices,DEVICE_KEY_BACKUP_SOURCE_LABELS,type DeviceKeyBackupSourceId,type DeviceKeyImportDecision} from './deviceKeyBackupCatalog';
import {checkDeviceKeyBackupPassphrase,checkDeviceKeyBackupSeat,decryptDeviceKeyBackup,DeviceKeyBackupError,DEVICE_KEY_BACKUP_MAX_ENTRIES,
  DEVICE_KEY_BACKUP_MAX_FILE_BYTES,encryptDeviceKeyBackup,validDeviceKeyBackupName,type DeviceKeyBackupEntry} from './deviceKeyBackupCrypto';
import {DEVICE_KEY_BACKUP_ARGS_MAX_BYTES,DeviceKeyBackupProofError,type DeviceKeyBackupProofVerifier} from './deviceKeyBackupProof';

/**
 * 인증키 백업 파일 — `POST /api/device-key-backup` (docs/claude/project-lifecycle.md 「인증키 백업 파일」).
 * Body: `{op, argsJson, issuedAt?, nonce?, proof?}`.
 * - `status`: per movable source, present or absent, how many keys, and — against the last file the person actually saved —
 *   which keys were added, changed or cannot be compared since. No value is read: names and each store's non-secret change
 *   marker only (below).
 * - `export` (owner proof): reads every movable key, encrypts it with the person's passphrase, answers the file text once with
 *   an `exportId`. It records nothing: a file that was never saved (save sheet cancelled, write failed, answer lost) must not
 *   turn 반납 점검 ✅.
 * - `export-saved`: the screen sends the `exportId` only after the file was written to disk. That id is 128 random bits held in
 *   this process's memory only, answered once to the owner-confirmed export, taken once, and gone after 15 minutes — so the
 *   confirmation needs no second Touch ID, and the only thing it can do is record that exact export's markers.
 * - `inspect`: opens a file with its passphrase and answers the names inside and which already exist here. Never a value.
 * - `import` (owner proof): writes the file's keys. A key whose name already exists here needs the person's decision
 *   (`skip`, `replace` for a one-key service, `keep-both` for a list) — without one nothing is written. A write whose outcome
 *   is unknown stops the rest; the same `requestId` answers the recorded result and never runs again. The request's slot is
 *   taken before the first await, so the same request sent twice runs once and the second answers `running`.
 * - `import-status`: that record, read only. `imports`: the recent records, for a screen reopened after the app quit.
 * Change markers (2026-12-12): the coverage check compares, per key, a digest of the store's own non-secret change marker
 * recorded at export time — the external AI row's key ID (a new value is a new row), the keychain item's modification date for
 * the voice and KAT keys (attributes only, src/keychainItemAttributes.ts), the GitHub account's revision, the Gemini settings'
 * per-save nonce. Never a value or a digest of one. A key with no marker now or in the record is 「값이 바뀌었는지 확인할 수
 * 없음」 — never ✅ by default.
 * Only the app screen reaches this route (`authorized` is the remote-control management check); export and import also need
 * Main's Touch ID proof (src-tauri/src/device_key_backup.rs). No AI tool or MCP has it. Server-only.
 */
export const DEVICE_KEY_BACKUP_PATH='/api/device-key-backup';
const BODY_BYTES=DEVICE_KEY_BACKUP_ARGS_MAX_BYTES+64*1024;
const REQUEST_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const READ_MS=5_000,WRITE_MS=20_000;
/** How long an answered export may be confirmed as saved, and how many may wait at once. */
export const DEVICE_KEY_EXPORT_CONFIRM_MS=15*60_000;
const MAX_PENDING_EXPORTS=8;

export interface DeviceKeyBackupStoredEntry {name:string;value:string;meta?:{monthlyCap?:number|null}}
/**
 * One key as the store lists it, without its value. `marker`: the store's own non-secret change marker (null when it cannot
 * say). `missing`: the store lists the key but its keychain item is gone — nothing to carry; shown, never counted as unsaved.
 */
export interface DeviceKeyInventoryEntry {name:string;marker:string|null;missing?:boolean}
/** A store write that did not finish: `failed` means nothing was written, `unknown` that it may have been. */
export class DeviceKeyWriteError extends Error{
  constructor(readonly outcome:'failed'|'unknown',readonly code:string){super(code);this.name='DeviceKeyWriteError';}
}
export interface DeviceKeyBackupSource {
  id:DeviceKeyBackupSourceId;
  /** The keys stored now, by name and change marker. No keychain value is read for this (attributes at most). */
  inventory():Promise<DeviceKeyInventoryEntry[]>;
  /** Every key that has a value, with that value and the same marker `inventory` gives, for the file. */
  read():Promise<(DeviceKeyBackupStoredEntry&{marker:string|null})[]>;
  /**
   * Writes one imported key. `new`: no key of that name exists; `replace` (one-key services only) and `keep-both` (lists only)
   * follow the person's decision. Answers `already` when this exact value is already here. Throws {@link DeviceKeyWriteError}.
   */
  write(entry:DeviceKeyBackupStoredEntry,mode:'new'|'replace'|'keep-both'):Promise<'written'|'already'>;
}
export interface DeviceKeyBackupHostDeps {
  appDataDir:string;
  sources:readonly DeviceKeyBackupSource[];
  verifier:DeviceKeyBackupProofVerifier;
  /** Whether this host can ask for the owner at all (macOS app). Shown by the screen; the verifier decides. */
  platform:string;
  now?():Date;
  /** Tests only: a cheaper scrypt. The app always uses the recorded default (src/deviceKeyBackupCrypto.ts). */
  kdf?:{name:'scrypt';N:number;r:number;p:number;keyLength:32};
}

type ImportOutcome='written'|'already'|'skipped'|'failed'|'unknown'|'not-run';
export interface DeviceKeyImportResult {index:number;source:DeviceKeyBackupSourceId;name:string;outcome:ImportOutcome;code:string|null}
interface ImportRecord {version:1;requestId:string;state:'running'|'done';startedAt:string;finishedAt:string|null;results:DeviceKeyImportResult[]}

function settle<T>(work:()=>Promise<T>,ms:number):Promise<{ok:true;value:T}|{ok:false;timeout:boolean;error:unknown}>{
  return new Promise(resolve=>{
    let done=false;
    const timer=setTimeout(()=>{if(!done){done=true;resolve({ok:false,timeout:true,error:null});}},ms);timer.unref?.();
    let started:Promise<T>;
    try{started=work();}catch(error){started=Promise.reject(error);}
    started.then(value=>{if(!done){done=true;clearTimeout(timer);resolve({ok:true,value});}},
      error=>{if(!done){done=true;clearTimeout(timer);resolve({ok:false,timeout:false,error});}});
  });
}
const nameDigest=(source:string,name:string)=>createHash('sha256').update(`agentstoz-key-backup-name\0${source}\0${name}`).digest('hex');
/** A digest of the store's non-secret change marker (never of a value), bound to the key's source and name. */
const markerDigest=(source:string,name:string,marker:string)=>createHash('sha256').update(`agentstoz-key-backup-marker\0${source}\0${name}\0${marker}`).digest('hex');
interface ExportedKey {n:string;m:string|null}
const HEX64=/^[0-9a-f]{64}$/;
function object(value:unknown,message='요청 형식을 확인하세요.'):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new DeviceKeyBackupError('KEY_BACKUP_REQUEST_INVALID',message);
  return value as Record<string,unknown>;
}
function fileText(value:unknown):string{
  if(typeof value!=='string'||!value||Buffer.byteLength(value,'utf8')>DEVICE_KEY_BACKUP_MAX_FILE_BYTES)throw new DeviceKeyBackupError('KEY_BACKUP_FILE_INVALID','인증키 백업 파일을 고르세요.');
  return value;
}

export type DeviceKeyBackupHost=ReturnType<typeof createDeviceKeyBackupHost>;

export function createDeviceKeyBackupHost(deps:DeviceKeyBackupHostDeps){
  const now=deps.now??(()=>new Date());
  const dir=join(deps.appDataDir,'device-key-backup');
  const importsDir=join(dir,'imports');
  const lastExportFile=join(dir,'last-export.json');
  const sources=new Map(deps.sources.map(s=>[s.id,s]));
  const running=new Set<string>();
  let exporting=false;
  /** Answered exports waiting for the screen's 「saved」: exportId → what that file holds. Memory only. */
  const pendingExports=new Map<string,{createdAt:string;keys:ExportedKey[];expiresAt:number}>();
  const prunePending=()=>{const t=now().getTime();for(const [id,p] of pendingExports)if(p.expiresAt<=t)pendingExports.delete(id);};

  function privateDir(path:string){
    mkdirSync(path,{recursive:true,mode:0o700});
    const s=lstatSync(path);
    if(!s.isDirectory()||s.isSymbolicLink())throw new DeviceKeyBackupError('KEY_BACKUP_STORAGE','인증키 백업 기록 폴더를 확인하세요.',500);
  }
  function writePrivate(path:string,folder:string,content:string){
    privateDir(folder);
    const temp=`${path}.${process.pid}.${randomUUID()}.tmp`;
    try{writeFileSync(temp,content,{mode:0o600,flag:'wx'});renameSync(temp,path);}
    catch(error){try{unlinkSync(temp);}catch{}throw error;}
  }
  function readJson(path:string):unknown{
    try{const s=lstatSync(path);if(!s.isFile()||s.isSymbolicLink()||s.size>1024*1024)return null;return JSON.parse(readFileSync(path,'utf8'));}
    catch{return null;}
  }

  /** Every source's keys; a source that cannot answer is `null` (shown as 「확인하지 못함」, never as absent). */
  async function currentInventory():Promise<Map<DeviceKeyBackupSourceId,DeviceKeyInventoryEntry[]|null>>{
    const out=new Map<DeviceKeyBackupSourceId,DeviceKeyInventoryEntry[]|null>();
    await Promise.all(DEVICE_KEY_BACKUP_SOURCE_IDS.map(async id=>{
      const source=sources.get(id);
      if(!source){out.set(id,[]);return;}
      const r=await settle(()=>source.inventory(),READ_MS);
      out.set(id,r.ok&&Array.isArray(r.value)?r.value.filter(e=>validDeviceKeyBackupName(e?.name)).map(e=>({name:e.name,marker:typeof e.marker==='string'&&e.marker?e.marker:null,...(e.missing===true?{missing:true}:{})})):null);
    }));
    return out;
  }
  /** The last file the person saved: per key, its name digest and marker digest (`m:null` in a v1 record — names only). */
  function lastExport():{createdAt:string;keys:Map<string,string|null>}|null{
    const raw=readJson(lastExportFile) as {version?:unknown;createdAt?:unknown;names?:unknown;keys?:unknown}|null;
    if(!raw||typeof raw.createdAt!=='string')return null;
    if(raw.version===1&&Array.isArray(raw.names)&&raw.names.every(n=>typeof n==='string'&&HEX64.test(n)))
      return {createdAt:raw.createdAt,keys:new Map((raw.names as string[]).map(n=>[n,null]))};
    if(raw.version===2&&Array.isArray(raw.keys)&&raw.keys.every(k=>k&&typeof k==='object'&&typeof k.n==='string'&&HEX64.test(k.n)&&(k.m===null||typeof k.m==='string'&&HEX64.test(k.m))))
      return {createdAt:raw.createdAt,keys:new Map((raw.keys as ExportedKey[]).map(k=>[k.n,k.m]))};
    return null;
  }

  /** What 반납 점검 and the key tab show: names, counts and compare results only. */
  async function status(){
    const inventory=await currentInventory(),last=lastExport();
    const rows=DEVICE_KEY_BACKUP_SOURCE_IDS.map(id=>{
      const list=inventory.get(id)??null;
      if(list===null)return {id,present:null,count:null,missing:null,added:null,changed:null,unverifiable:null};
      let added=0,changed=0,unverifiable=0;
      const carried=list.filter(e=>!e.missing);
      for(const e of carried){
        const n=nameDigest(id,e.name);
        if(!last||!last.keys.has(n)){added++;continue;}
        const m=last.keys.get(n)??null;
        if(m===null||e.marker===null)unverifiable++;
        else if(m!==markerDigest(id,e.name,e.marker))changed++;
      }
      return {id,present:list.length>0,count:carried.length,missing:list.length-carried.length,added,changed,unverifiable};
    });
    const unreadable=rows.some(r=>r.present===null);
    const sum=(k:'added'|'changed'|'unverifiable'|'missing')=>rows.reduce((t,r)=>t+(r[k]??0),0);
    const behind=sum('added')+sum('changed')+sum('unverifiable');
    return {
      sources:rows,
      lastExport:last?{createdAt:last.createdAt,coversAll:!unreadable&&behind===0}:null,
      // Nothing to move counts as covered: a device with no movable key needs no file. A key whose value is gone from the
      // keychain cannot be carried, so it never holds this open.
      needsFile:unreadable||behind>0,
      changed:sum('changed'),unverifiable:sum('unverifiable'),missing:sum('missing'),
      ownerConfirm:(deps.verifier.available?'available':deps.platform==='darwin'?'app-only':'mac-only') as 'available'|'app-only'|'mac-only',
    };
  }

  async function exportFile(args:Record<string,unknown>){
    const passphrase=checkDeviceKeyBackupPassphrase(args.passphrase);
    const createdSeat=checkDeviceKeyBackupSeat(args.createdSeat);
    if(exporting)throw new DeviceKeyBackupError('KEY_BACKUP_BUSY','인증키 백업 파일을 만드는 중입니다. 끝난 뒤 다시 누르세요.',409);
    exporting=true;
    try{
      const entries:DeviceKeyBackupEntry[]=[];
      const keys:ExportedKey[]=[];
      for(const id of DEVICE_KEY_BACKUP_SOURCE_IDS){
        const source=sources.get(id);if(!source)continue;
        const r=await settle(()=>source.read(),READ_MS*4);
        if(!r.ok||!Array.isArray(r.value))throw new DeviceKeyBackupError('KEY_BACKUP_SOURCE_UNREADABLE',
          `${DEVICE_KEY_BACKUP_SOURCE_LABELS[id]}을(를) 읽지 못해 파일을 만들지 않았습니다. 키체인이 잠겨 있지 않은지 확인하고 다시 누르세요.`,409);
        for(const e of r.value){
          if(!validDeviceKeyBackupName(e?.name)||typeof e.value!=='string'||!e.value)continue;
          entries.push({source:id,name:e.name,value:e.value,...(e.meta&&e.meta.monthlyCap!==undefined?{meta:{monthlyCap:e.meta.monthlyCap}}:{})});
          keys.push({n:nameDigest(id,e.name),m:typeof e.marker==='string'&&e.marker?markerDigest(id,e.name,e.marker):null});
        }
      }
      if(!entries.length)throw new DeviceKeyBackupError('KEY_BACKUP_NOTHING','이 기기에는 옮길 인증키가 없습니다.',409);
      if(entries.length>DEVICE_KEY_BACKUP_MAX_ENTRIES)throw new DeviceKeyBackupError('KEY_BACKUP_TOO_LARGE','키가 너무 많아 한 파일에 담지 못했습니다.',413);
      const at=now();
      const text=await encryptDeviceKeyBackup({entries,passphrase,createdSeat,now:at,...(deps.kdf?{kdf:deps.kdf}:{})});
      const counts=Object.fromEntries(DEVICE_KEY_BACKUP_SOURCE_IDS.map(id=>[id,entries.filter(e=>e.source===id).length]));
      for(const e of entries)e.value='';
      // Nothing is recorded yet: only the screen's 「saved」 for this exportId (export-saved) makes it the last file.
      prunePending();
      while(pendingExports.size>=MAX_PENDING_EXPORTS)pendingExports.delete(pendingExports.keys().next().value!);
      const exportId=randomUUID();
      pendingExports.set(exportId,{createdAt:at.toISOString(),keys,expiresAt:at.getTime()+DEVICE_KEY_EXPORT_CONFIRM_MS});
      const stamp=at.toISOString().slice(0,16).replace(/[-:]/g,'').replace('T','-');
      // `createdAt` is what export-saved records as the last file's time: a screen whose confirmation answer was lost compares
      // it with status's `lastExport.createdAt` instead of guessing (2026-12-12).
      // No seat → no seat word in the name (it used to say 「device」, which read like a seat; C-8, S4 2026-12-12).
      return {fileName:`agentstoz-keys-${createdSeat?`${createdSeat}-`:''}${stamp}.agentstoz-keys.json`,text,total:entries.length,counts,exportId,createdAt:at.toISOString()};
    }finally{exporting=false;}
  }

  /** The screen saw the file written to disk: record that export as the last file. Single use; unknown or expired is refused. */
  function exportSaved(args:Record<string,unknown>){
    const exportId=args.exportId;
    if(typeof exportId!=='string'||!REQUEST_ID.test(exportId))throw new DeviceKeyBackupError('KEY_BACKUP_REQUEST_INVALID','파일 만들기 기록을 확인하세요.');
    prunePending();
    const pending=pendingExports.get(exportId);
    if(!pending)throw new DeviceKeyBackupError('KEY_BACKUP_EXPORT_UNKNOWN','이 파일 만들기 기록이 없거나 시간이 지났습니다 — 반납 점검에 반영하려면 파일을 다시 만드세요.',409);
    pendingExports.delete(exportId);
    writePrivate(lastExportFile,dir,JSON.stringify({version:2,createdAt:pending.createdAt,keys:pending.keys}));
    return {recorded:true as const,createdAt:pending.createdAt};
  }

  async function opened(args:Record<string,unknown>){
    const {header,payload}=await decryptDeviceKeyBackup(fileText(args.fileText),args.passphrase);
    const inventory=await currentInventory();
    const entries=payload.credentials.map((e,index)=>{
      const list=inventory.get(e.source)??null;
      return {index,source:e.source,name:e.name,exists:list===null?null:list.some(k=>k.name===e.name),choices:deviceKeyImportChoices(e.source)};
    });
    return {header,payload,entries};
  }

  async function inspect(args:Record<string,unknown>){
    const {header,payload,entries}=await opened(args);
    for(const e of payload.credentials)e.value='';
    return {createdSeat:header.createdSeat,createdAt:header.createdAt,entries,browserLogins:'reserved' as const};
  }

  function recordPath(requestId:string){return join(importsDir,`${requestId}.json`);}
  function readRecord(requestId:string):ImportRecord|null{
    const r=readJson(recordPath(requestId)) as ImportRecord|null;
    return r&&r.version===1&&r.requestId===requestId&&Array.isArray(r.results)?r:null;
  }
  function saveRecord(record:ImportRecord){writePrivate(recordPath(record.requestId),importsDir,JSON.stringify(record));}
  /** A record left `running` by an earlier sidecar: its writes may or may not have landed. */
  function view(record:ImportRecord){
    const interrupted=record.state==='running'&&!running.has(record.requestId);
    return {requestId:record.requestId,state:interrupted?'interrupted':record.state,startedAt:record.startedAt,finishedAt:record.finishedAt,results:record.results};
  }

  async function importFile(args:Record<string,unknown>){
    const requestId=args.requestId;
    if(typeof requestId!=='string'||!REQUEST_ID.test(requestId))throw new DeviceKeyBackupError('KEY_BACKUP_REQUEST_INVALID','가져오기 요청 ID를 확인하세요.');
    // The same request is never run twice: while it runs it answers `running`, afterwards what that run recorded.
    if(running.has(requestId))return {...importStatus({requestId}),replayed:true};
    const existing=readRecord(requestId);
    if(existing)return {...view(existing),replayed:true};
    if(running.size)throw new DeviceKeyBackupError('KEY_BACKUP_IMPORT_RUNNING','다른 가져오기가 진행 중입니다. 끝난 뒤 다시 시도하세요.',409);
    // Taken before the first await (opening the file runs scrypt for seconds): a second send of this request, or another
    // request, cannot start meanwhile, and import-status answers `running` instead of `absent`.
    running.add(requestId);
    try{
      const rawDecisions=args.decisions===undefined?[]:args.decisions;
      if(!Array.isArray(rawDecisions)||rawDecisions.length>DEVICE_KEY_BACKUP_MAX_ENTRIES)throw new DeviceKeyBackupError('KEY_BACKUP_REQUEST_INVALID','고른 처리 방법을 확인하세요.');
      const decisions=new Map<number,DeviceKeyImportDecision>();
      for(const raw of rawDecisions){
        const d=object(raw,'고른 처리 방법을 확인하세요.');
        if(typeof d.index!=='number'||!Number.isSafeInteger(d.index)||d.index<0||!['skip','replace','keep-both'].includes(d.decision as string)||decisions.has(d.index))
          throw new DeviceKeyBackupError('KEY_BACKUP_REQUEST_INVALID','고른 처리 방법을 확인하세요.');
        decisions.set(d.index,d.decision as DeviceKeyImportDecision);
      }
      const {payload,entries}=await opened(args);
      try{
        // Every clash is decided before the first write: an import never overwrites a key the person was not asked about.
        const undecided=entries.filter(e=>e.exists!==false&&!decisions.has(e.index));
        if(undecided.length)throw Object.assign(new DeviceKeyBackupError('KEY_BACKUP_DECISION_REQUIRED',
          e2s(undecided.length)+'이 이 기기에 이미 있거나 확인하지 못했습니다. 각각 어떻게 할지 고른 뒤 다시 가져오세요.',409),{undecided:undecided.map(e=>e.index)});
        for(const [index,decision] of decisions){
          const entry=entries[index];
          if(!entry)throw new DeviceKeyBackupError('KEY_BACKUP_REQUEST_INVALID','고른 처리 방법을 확인하세요.');
          if(decision!=='skip'&&!entry.choices.includes(decision))throw new DeviceKeyBackupError('KEY_BACKUP_REQUEST_INVALID',`${entry.name}에는 고를 수 없는 처리 방법입니다.`);
        }
        const record:ImportRecord={version:1,requestId,state:'running',startedAt:now().toISOString(),finishedAt:null,
          results:entries.map(e=>({index:e.index,source:e.source,name:e.name,outcome:'not-run',code:null}))};
        // Written before the first key: an app that quits mid-import leaves 「결과 모름」, never a silent retry.
        saveRecord(record);
        let stopped=false;
        for(const e of entries){
          const result=record.results[e.index]!;
          if(stopped)continue;
          const decision=decisions.get(e.index);
          if(decision==='skip'){result.outcome='skipped';continue;}
          const source=sources.get(e.source);
          if(!source){result.outcome='failed';result.code='KEY_BACKUP_SOURCE_UNAVAILABLE';continue;}
          const mode=e.exists===false?'new':decision==='replace'?'replace':'keep-both';
          const value=payload.credentials[e.index]!;
          const r=await settle(()=>source.write({name:value.name,value:value.value,...(value.meta?{meta:value.meta}:{})},mode),WRITE_MS);
          if(r.ok){result.outcome=r.value==='already'?'already':'written';}
          else if(!r.timeout&&r.error instanceof DeviceKeyWriteError&&r.error.outcome==='failed'){result.outcome='failed';result.code=r.error.code;}
          // A late or unexplained answer may have written the key: stop, and never write the rest on a guess.
          else{result.outcome='unknown';result.code=r.timeout?'KEY_BACKUP_WRITE_TIMEOUT':r.error instanceof DeviceKeyWriteError?r.error.code:'KEY_BACKUP_WRITE_UNKNOWN';stopped=true;}
          saveRecord(record);
        }
        record.state='done';record.finishedAt=now().toISOString();
        saveRecord(record);
        return {...view(record),replayed:false};
      }finally{for(const c of payload.credentials)c.value='';}
    }finally{running.delete(requestId);}
  }

  function importStatus(args:Record<string,unknown>){
    const requestId=args.requestId;
    if(typeof requestId!=='string'||!REQUEST_ID.test(requestId))throw new DeviceKeyBackupError('KEY_BACKUP_REQUEST_INVALID','가져오기 요청 ID를 확인하세요.');
    const record=readRecord(requestId);
    if(!record)return {requestId,state:running.has(requestId)?'running':'absent',startedAt:null,finishedAt:null,results:[]};
    return view(record);
  }
  /** The most recent import records (newest first), for a screen reopened after the app quit mid-import. */
  function imports(){
    if(!existsSync(importsDir))return {imports:[]};
    const rows=readdirSync(importsDir).filter(f=>/^[0-9a-f-]{36}\.json$/.test(f)).flatMap(f=>{const r=readRecord(f.slice(0,36));return r?[view(r)]:[];});
    rows.sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
    return {imports:rows.slice(0,10)};
  }

  async function manage(body:unknown){
    const input=object(body);
    const op=input.op;
    if(typeof input.argsJson!=='string'||input.argsJson.length>DEVICE_KEY_BACKUP_ARGS_MAX_BYTES)throw new DeviceKeyBackupError('KEY_BACKUP_REQUEST_INVALID','요청 형식을 확인하세요.');
    if(op==='export'||op==='import'){
      const verified=deps.verifier.verify(input);
      return verified.operation==='export'?exportFile(verified.args):importFile(verified.args);
    }
    let args:Record<string,unknown>;
    try{args=object(JSON.parse(input.argsJson));}catch{throw new DeviceKeyBackupError('KEY_BACKUP_REQUEST_INVALID','요청 형식을 확인하세요.');}
    switch(op){
      case 'status':return status();
      case 'export-saved':return exportSaved(args);
      case 'inspect':return inspect(args);
      case 'import-status':return importStatus(args);
      case 'imports':return imports();
      default:throw new DeviceKeyBackupError('KEY_BACKUP_REQUEST_INVALID','지원하지 않는 인증키 백업 요청입니다.');
    }
  }

  return {manage,status,
    /** For 반납 점검: per source present (true/false) or unreadable (null). */
    async presence(){
      const s=await status();
      // `count` (keys that can be carried) lets a partly missing list say how many still move (2026-12-12).
      return {sources:s.sources.map(({id,present,missing,count})=>({id,present,count,...(missing?{missing}:{})})),lastExport:s.lastExport,needsFile:s.needsFile,
        changed:s.changed,unverifiable:s.unverifiable,ownerConfirm:s.ownerConfirm};
    },
  };
}
function e2s(n:number){return n===1?'키 1개':`키 ${n}개`;}

/** The route. `authorized` must be the app-screen management check; everything else is refused before parsing. */
export async function handleDeviceKeyBackupRequest(request:Request,host:DeviceKeyBackupHost,authorized:boolean):Promise<Response>{
  const headers={'Cache-Control':'private, no-store'};
  if(!authorized)return Response.json({success:false,code:'KEY_BACKUP_FORBIDDEN',error:'인증키 백업 파일은 AgentsToZ 앱 화면에서만 다룰 수 있습니다.'},{status:403,headers});
  let body:unknown;
  try{body=await localManagedJson(request,BODY_BYTES);}
  catch{return Response.json({success:false,code:'KEY_BACKUP_REQUEST_INVALID',error:'요청 형식을 확인하세요.'},{status:400,headers});}
  try{return Response.json({success:true,...await host.manage(body)},{headers});}
  catch(error){
    if(error instanceof DeviceKeyBackupError){
      const undecided=(error as {undecided?:unknown}).undecided;
      return Response.json({success:false,code:error.code,error:error.message,...(Array.isArray(undecided)?{undecided}:{})},{status:error.status,headers});
    }
    if(error instanceof DeviceKeyBackupProofError)return Response.json({success:false,code:error.code,error:error.message},{status:403,headers});
    // Anything else may carry a store's own words: the screen gets a fixed sentence, and nothing is logged.
    return Response.json({success:false,code:'KEY_BACKUP_FAILED',error:'인증키 백업 요청을 처리하지 못했습니다.'},{status:500,headers});
  }
}
