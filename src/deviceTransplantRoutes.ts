import {createHash,randomUUID} from 'node:crypto';
import {lstatSync,mkdirSync,opendirSync,readdirSync,realpathSync,rmdirSync} from 'node:fs';
import {basename,dirname,join,resolve,sep} from 'node:path';
import {localManagedJson} from './localManagedJson';
import {DeviceGitError,type DeviceGitRunner} from './deviceGitRunner';
import {DeviceBackupManifestError,DeviceBackupManifestStore,type DeviceBackupManifest,type DeviceBackupManifestItem} from './deviceBackupManifest';
import {describeRemoteUrl} from './deviceBackupScan';
import {DEVICE_TRANSPLANT_MANIFEST_MAX_BYTES,DeviceTransplantImportError,exportManifest,parseImportedManifest} from './deviceTransplantManifestImport';
import {mapTransplantItems,pairTransplantRoots,type DeviceTransplantMapStatus,type DeviceTransplantRootPair,type DeviceTransplantTargetFolder,type DeviceTransplantTargetRoot,type DeviceTransplantWarning} from './deviceTransplantPathMap';
import {buildTransplantChecklist,type DeviceTransplantChecklistEntry} from './deviceTransplantChecklist';
import {DeviceTransplantError,runDeviceTransplant,transplantItemPlan,verifyTransplantRefs,type DeviceTransplantSourceResolver} from './deviceTransplant';
import {
  DeviceTransplantReceiptError,DeviceTransplantReceiptStore,deviceTransplantFolderHash,
  type DeviceTransplantMemoryState,type DeviceTransplantPortState,type DeviceTransplantReceipt,type DeviceTransplantRecord,
} from './deviceTransplantReceipts';
import {pathEntryExists,readPrivateFileStrict,writePrivateFileAtomically} from './remoteControlHostVault';
import {DEVICE_TRANSPLANT_CODE_TEXT} from './deviceTransplantText';

/**
 * 기기 이식 (설계 §3 1–8단계, 2단계 구현) — one local endpoint, `POST /api/device-transplant` with an `op`:
 * - `export`: a finished local backup as the file the new device imports (the importer's own normalized form).
 * - `import`: an exported backup file from another device. Untrusted: `parseImportedManifest` accepts exactly a finished
 *   version-1 manifest. Kept (0600) under `<app-data>/device-transplant/imports/<backupId>.json` so a later run or 「다시
 *   확인」 does not need the file again. A different file with the same backup ID is refused, never swapped in.
 * - `preview`: the manifest mapped onto this device's registered roots (the person confirms each root), each project's
 *   target folder, what the folder holds now, and the path map's 「주의」 warnings. Read-only.
 * - `plan`: the same, with the projects the person ticked, as a plan whose hash the screen shows. Ten minutes, then gone.
 * - `run`: start (or resume) exactly that plan, one project at a time inside its workspace lease (src/deviceTransplant.ts).
 *   Then step 4 registers each `done` project as a NEW folder-only entry (no port number, so nothing collides) and step 5
 *   links a fresh clone's long-term memory when its config is absent. Provenance stays in the transplant receipt.
 * - `status` / `list`: receipts, plus the manual checklist (step 7). `verify`: step 8 again, read-only.
 * Nothing here pushes, deletes or force-updates anything, and a non-empty folder is never written into (the engine
 * decides again at run time). Only the app screen reaches this route (`authorized`); AI agents get nothing here.
 */
export const DEVICE_TRANSPLANT_PATH='/api/device-transplant';
export const DEVICE_TRANSPLANT_PLAN_TTL_MS=10*60_000;
/** An import carries the file as a JSON string: escaping can double it. Every other op is far smaller. */
const BODY_BYTES=2*DEVICE_TRANSPLANT_MANIFEST_MAX_BYTES+64*1024;
const MAX_PLANS=64,MAX_FAILURES=16,MAX_SESSIONS=16,MAX_IMPORTS=64;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KEY=/^[0-9a-f]{64}$/;
const ID_TOKEN=/^[A-Za-z0-9][A-Za-z0-9_=+/.:-]{0,199}$/;
const SHA=/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const REMOTE_NAME=/^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export class DeviceTransplantHostError extends Error {constructor(readonly code:string,message:string,readonly status=400){super(message);this.name='DeviceTransplantHostError';}}

export interface DeviceTransplantHostDeps {
  appDataDir:string;
  /** This (the target) device's platform. */
  platform:string;
  /** The workspace roots registered on this device (`id` = workspaceRootId, absolute `path`). */
  roots():Promise<DeviceTransplantTargetRoot[]>;
  runner():Promise<DeviceGitRunner>;
  /** The folder's workspace lease. A busy lease throws an error whose `code` is WORKSPACE_LEASE_BUSY. */
  withLease<T>(folder:string,work:()=>Promise<T>):Promise<T>;
  resolveSource:DeviceTransplantSourceResolver;
  /** Step 4: a NEW project entry (no port number) unless the folder is already registered. */
  registerProject(input:{name:string;folderPath:string;githubUrl:string|null}):Promise<{portId:string;created:boolean}>;
  /** Step 5: `linkMemoryFromManifest` (project-memory-server.ts) — creates the config only when none exists. */
  linkMemory(folderPath:string,memoryId:string):{state:'created'}|{state:'exists';matches:boolean};
  /** Step 8 again: the folder of a registered project (null when it is not registered any more). */
  projectFolder(portId:string):Promise<string|null>;
  /** Step 8 again: the memory ID bound in a folder, or null. */
  memoryIdAt(folderPath:string):string|null;
  /** Tests only: accept `file:` repositories in an imported manifest. */
  allowLocal?:boolean;
  now?():Date;
}

export type DeviceTransplantFolderState='absent'|'empty'|'same-repo'|'other'|'not-folder'|'unreadable'|'unknown';
export interface DeviceTransplantPreviewItem {
  itemKey:string;name:string;
  backupStatus:DeviceBackupManifestItem['result']['status'];backupCode:string|null;
  repoKey:string|null;branches:number;currentBranch:string|null;wipBranches:number;linkedWorktrees:number;
  secretNames:string[];lfs:boolean;submodules:number;hasMemory:boolean;
  folderPath:string|null;targetRootId:string|null;relPath:string|null;
  mapStatus:DeviceTransplantMapStatus;warnings:DeviceTransplantWarning[];
  folderState:DeviceTransplantFolderState;
  /** Whether the person may tick it, and why not. */
  selectable:boolean;reason:string|null;
  /** Ticked at first: selectable and no 「주의」. A caution item waits for the person. */
  defaultInclude:boolean;
}
export interface DeviceTransplantPlanItem {itemKey:string;name:string;action:'transplant'|'skip';reason:string|null;folderPath:string|null;folderState:DeviceTransplantFolderState}

export interface DeviceTransplantVerifyItem {
  itemKey:string;name:string;
  /** Whether this item was read again (done or partial, and its folder is known). */
  checked:boolean;folder:'found'|'unknown'|'not-transplanted';
  refs:{ok:boolean;total:number;failed:number;codes:string[]}|null;
  registered:boolean|null;
  /** `left`: an existing repository whose memory config the transplant deliberately did not touch (advice, not a fault). */
  memory:'match'|'other'|'absent'|'left'|'none'|null;
}

export type DeviceTransplantHost=ReturnType<typeof createDeviceTransplantHost>;

// ── request reading ────────────────────────────────────────────────────────

const invalid=(message:string)=>new DeviceTransplantHostError('DEVICE_TRANSPLANT_REQUEST_INVALID',message);
function object(value:unknown):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw invalid('요청 형식을 확인하세요.');
  return value as Record<string,unknown>;
}
function uuid(value:unknown,label:string):string{
  if(typeof value!=='string'||!UUID.test(value))throw invalid(`${label}를 확인하세요.`);
  return value;
}
function plainRecord(value:unknown,label:string,max:number):Record<string,unknown>{
  if(value===undefined)return {};
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype)throw invalid(`${label}을 확인하세요.`);
  const keys=Object.keys(value);
  if(keys.length>max)throw invalid(`${label}이 너무 많습니다.`);
  return value as Record<string,unknown>;
}
/** The person's root pairing: source rootKey → this device's root ID, or null to leave that root out. */
function rootChoices(value:unknown):Record<string,string|null>{
  const raw=plainRecord(value,'루트 선택',64),out:Record<string,string|null>=Object.create(null);
  for(const [key,choice] of Object.entries(raw)){
    if(!ID_TOKEN.test(key)||(choice!==null&&(typeof choice!=='string'||!choice||choice.length>200||/[\0-\x1f]/.test(choice))))throw invalid('루트 선택을 확인하세요.');
    out[key]=choice;
  }
  return {...out};
}
/** A folder the person picked instead of the backup's place: a registered root and a path under it. */
function overrides(value:unknown):Record<string,{targetRootId:string;relPath:string}>{
  const raw=plainRecord(value,'바꾼 폴더',256),out:Record<string,{targetRootId:string;relPath:string}>={};
  for(const [key,v] of Object.entries(raw)){
    const o=v as {targetRootId?:unknown;relPath?:unknown};
    if(!KEY.test(key)||!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).some(k=>k!=='targetRootId'&&k!=='relPath')
      ||typeof o.targetRootId!=='string'||!o.targetRootId||o.targetRootId.length>200||typeof o.relPath!=='string'||o.relPath.length>1024)throw invalid('바꾼 폴더를 확인하세요.');
    out[key]={targetRootId:o.targetRootId,relPath:o.relPath};
  }
  return out;
}
function keyList(value:unknown,label:string):string[]{
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>256||!value.every(v=>typeof v==='string'&&KEY.test(v)))throw invalid(`${label} 목록을 확인하세요.`);
  return [...new Set(value as string[])];
}

// ── imported manifests ─────────────────────────────────────────────────────

export interface DeviceTransplantImportSummary {
  backupId:string;seat:string;platform:string;createdAt:string;finishedAt:string|null;status:string;
  itemCount:number;pushedCount:number;rootCount:number;
}
function importSummary(m:Readonly<DeviceBackupManifest>):DeviceTransplantImportSummary{
  return {backupId:m.backupId,seat:m.seat,platform:m.platform,createdAt:m.createdAt,finishedAt:m.finishedAt,status:m.status,
    itemCount:m.items.length,pushedCount:m.items.filter(i=>i.result.status==='pushed').length,rootCount:m.roots.length};
}

/** Imported backup files, normalized, one 0600 file per backup. Read back through the importer every time. */
export class DeviceTransplantImportStore {
  readonly dir:string;
  constructor(appDataDir:string,private readonly allowLocal:boolean){this.dir=join(appDataDir,'device-transplant','imports');}
  private file(backupId:string){if(!UUID.test(backupId))throw invalid('백업 ID를 확인하세요.');return join(this.dir,`${backupId}.json`);}
  read(backupId:string):Readonly<DeviceBackupManifest>|null{
    const file=this.file(backupId),raw=readPrivateFileStrict(file);
    if(raw===null){if(pathEntryExists(file))throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_IMPORT_UNREADABLE','가져온 백업 기록을 읽지 못했습니다. 파일을 다시 가져오세요.',500);return null;}
    const manifest=parseImportedManifest(raw,{allowLocal:this.allowLocal});
    if(manifest.backupId!==backupId)throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_IMPORT_UNREADABLE','가져온 백업 기록을 읽지 못했습니다. 파일을 다시 가져오세요.',500);
    return manifest;
  }
  /** Keep one import. The same backup ID with different content is refused: a backup never changes after it ends. */
  save(manifest:Readonly<DeviceBackupManifest>):'saved'|'same'{
    const text=JSON.stringify(manifest),file=this.file(manifest.backupId),existing=readPrivateFileStrict(file);
    if(existing!==null){
      if(existing===text)return 'same';
      throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_IMPORT_CONFLICT','같은 백업 ID의 다른 기록을 이미 가져왔습니다. 옛 기기에서 다시 내보낸 파일인지 확인하세요.',409);
    }
    if(pathEntryExists(file))throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_IMPORT_UNREADABLE','가져온 백업 기록을 읽지 못했습니다.',500);
    if(this.names().length>=MAX_IMPORTS)throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_TOO_MANY_IMPORTS','가져온 백업 기록이 너무 많습니다.',429);
    mkdirSync(this.dir,{recursive:true,mode:0o700});
    writePrivateFileAtomically(this.dir,file,text);
    return 'saved';
  }
  private names():string[]{try{return readdirSync(this.dir).filter(n=>/^[0-9a-f-]{36}\.json$/.test(n)).slice(0,512);}catch{return [];}}
  list():DeviceTransplantImportSummary[]{
    const out:DeviceTransplantImportSummary[]=[];
    for(const name of this.names()){try{const m=this.read(name.slice(0,-5));if(m)out.push(importSummary(m));}catch{/* unreadable: not listed */}}
    return out.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,MAX_IMPORTS);
  }
}

// ── folders ────────────────────────────────────────────────────────────────

/** `https://github.com/<owner>/<repo>` for a GitHub key, else null (the registration's githubUrl). */
export function transplantGithubWebUrl(repoKey:string|null):string|null{
  const m=repoKey?/^github\.com\/([A-Za-z0-9][A-Za-z0-9_.-]*)\/([A-Za-z0-9][A-Za-z0-9_.-]*)$/.exec(repoKey):null;
  return m?`https://github.com/${m[1]}/${m[2]}`:null;
}

/**
 * The target folder with its parent resolved through the file system (a root registered through a symlinked path
 * still gives one folder, one receipt hash and one registration). The last name is kept as it is: a symlink there stays
 * a symlink, which the engine refuses as not a folder.
 */
export function canonicalTransplantFolder(path:string):string{
  const leaf=basename(path),rest:string[]=[];
  let cursor=dirname(resolve(path));
  for(;;){
    try{return join(realpathSync(cursor),...rest.reverse(),leaf);}
    catch{const parent=dirname(cursor);if(parent===cursor)return resolve(path);rest.push(basename(cursor));cursor=parent;}
  }
}

/**
 * What the target folder holds, for the preview's label only (the engine inspects again before it writes anything).
 * `same-repo`: a repository whose own top level is this folder and whose one origin URL names the backup's repository.
 */
export async function transplantFolderState(runner:DeviceGitRunner,folder:string|null,repoKey:string|null):Promise<DeviceTransplantFolderState>{
  if(!folder)return 'unknown';
  let st;
  try{st=lstatSync(folder);}catch(error){return (error as {code?:string})?.code==='ENOENT'?'absent':'unreadable';}
  if(st.isSymbolicLink()||!st.isDirectory())return 'not-folder';
  let names:string[]=[];
  try{const dir=opendirSync(folder);try{for(let e=dir.readSync();e&&names.length<2;e=dir.readSync())names.push(e.name);}finally{dir.closeSync();}}catch{return 'unreadable';}
  if(!names.length)return 'empty';
  try{lstatSync(join(folder,'.git'));}catch{return 'other';}
  if(!repoKey)return 'other';
  const read=(args:string[])=>runner.text(args,{cwd:folder,timeoutMs:30_000,maxOutputBytes:256*1024});
  const listed=await read(['remote']);
  const remotes=listed.code===0?listed.stdout.split(/\r?\n/).map(s=>s.trim()).filter(Boolean):[];
  const name=remotes.includes('origin')?'origin':remotes.length===1?remotes[0]!:null;
  if(!name||!REMOTE_NAME.test(name))return 'other';
  const urls=await read(['remote','get-url','--all',name]);
  const list=urls.code===0?urls.stdout.split(/\r?\n/).map(s=>s.trim()).filter(Boolean):[];
  return list.length===1&&describeRemoteUrl(list[0]!).repoKey?.toLowerCase()===repoKey.toLowerCase()?'same-repo':'other';
}

/**
 * Whether a resolved folder still lies under its resolved root. A link inside the root (`root/link → /elsewhere`) would
 * otherwise send the clone and the project entry outside the registered root.
 */
export function transplantFolderInsideRoot(folder:string,rootPath:string,platform:string):boolean{
  let root:string;try{root=realpathSync(rootPath);}catch{root=resolve(rootPath);}
  const fold=(p:string)=>platform==='darwin'||platform==='win32'?p.normalize('NFC').toLowerCase():p;
  const f=fold(folder),r=fold(root).replace(/[\\/]+$/,'');
  return f.startsWith(r+sep)||(sep!=='/'&&f.startsWith(r+'/'));
}

/** A clone that never opened a work tree (only `.git`, HEAD with no index): not a project yet; 이어서 실행 continues it. */
export function transplantWorkTreeMissing(receipt:DeviceTransplantReceipt):boolean{
  return receipt.code==='CHECKOUT_MISSING'||receipt.head?.code==='CHECKOUT_FAILED';
}
/** Steps 4–5 still owed: a done or partial item with a work tree and no registration yet (an interrupted run, an app quit). */
export function transplantRegistrationPending(receipt:DeviceTransplantReceipt):boolean{
  return (receipt.status==='done'||receipt.status==='partial')&&!transplantWorkTreeMissing(receipt)&&!receipt.registration;
}
/** What 「이어서 실행」 can still finish for this record. */
export function transplantResumable(record:DeviceTransplantRecord,interrupted:boolean):boolean{
  return interrupted||record.items.some(i=>i.status==='unknown'||transplantRegistrationPending(i)||(i.status==='partial'&&transplantWorkTreeMissing(i)));
}

const FOLDER_SKIP:Partial<Record<DeviceTransplantFolderState,string>>={other:'TARGET_NOT_EMPTY','not-folder':'TARGET_NOT_FOLDER',unreadable:'TARGET_UNREADABLE',unknown:'MAPPING_BLOCKED'};

function parseRefs(stdout:string):Map<string,string>{
  const out=new Map<string,string>();
  for(const line of stdout.split('\n')){const [ref,sha]=line.split('\0');if(ref&&sha&&SHA.test(sha.trim()))out.set(ref,sha.trim());}
  return out;
}

// ── the host ───────────────────────────────────────────────────────────────

interface StoredPlan {backupId:string;planHash:string;items:DeviceTransplantPlanItem[];targets:DeviceTransplantTargetFolder[];expiresAt:number}
interface Session {backupId:string;targets:DeviceTransplantTargetFolder[]}

export function createDeviceTransplantHost(deps:DeviceTransplantHostDeps){
  const store=new DeviceTransplantReceiptStore(deps.appDataDir);
  const imports=new DeviceTransplantImportStore(deps.appDataDir,deps.allowLocal===true);
  const backups=new DeviceBackupManifestStore(deps.appDataDir);
  const now=deps.now??(()=>new Date());
  const plans=new Map<string,StoredPlan>();
  const sessions=new Map<string,Session>();
  const failures=new Map<string,{code:string;message:string}>();
  let running:{transplantId:string;done:Promise<void>;controller:AbortController}|null=null;
  let closed=false;

  const prune=()=>{const t=now().getTime();for(const [id,p] of plans)if(p.expiresAt<=t)plans.delete(id);};
  const remember=(id:string,error:unknown)=>{
    const code=(error as {code?:unknown})?.code;
    failures.set(id,{code:typeof code==='string'?code:'DEVICE_TRANSPLANT_FAILED',
      message:error instanceof DeviceTransplantError||error instanceof DeviceTransplantReceiptError?error.message:'이식을 끝내지 못했습니다. 기록을 확인하세요.'});
    while(failures.size>MAX_FAILURES)failures.delete(failures.keys().next().value!);
  };
  const keepSession=(id:string,session:Session)=>{sessions.delete(id);sessions.set(id,session);while(sessions.size>MAX_SESSIONS)sessions.delete(sessions.keys().next().value!);};
  // A kept import never changes (a different file with the same ID is refused), so a parsed copy can be reused.
  const parsed=new Map<string,Readonly<DeviceBackupManifest>>();
  function readImport(backupId:string):Readonly<DeviceBackupManifest>|null{
    const cached=parsed.get(backupId);if(cached)return cached;
    const manifest=imports.read(backupId);
    if(manifest){parsed.set(backupId,manifest);while(parsed.size>4)parsed.delete(parsed.keys().next().value!);}
    return manifest;
  }
  function manifestOf(backupId:string):Readonly<DeviceBackupManifest>{
    const manifest=readImport(backupId);
    if(!manifest)throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_IMPORT_MISSING','이 백업 기록을 아직 가져오지 않았습니다. 옛 기기에서 내보낸 파일을 가져오세요.',404);
    return manifest;
  }

  /** Steps 2 and the folder check: the same computation for preview and plan. */
  async function mapping(input:Record<string,unknown>){
    const backupId=uuid(input.backupId,'백업 ID'),choices=rootChoices(input.rootChoices),override=overrides(input.overrides);
    const manifest=manifestOf(backupId);
    const [targetRoots,runner]=await Promise.all([deps.roots(),deps.runner()]);
    const roots:DeviceTransplantRootPair[]=pairTransplantRoots(manifest.roots,targetRoots,choices);
    const mapped=mapTransplantItems({sourcePlatform:manifest.platform,targetPlatform:deps.platform,roots,targetRoots,
      items:manifest.items.map(i=>({itemKey:i.itemKey,name:i.name,rootKey:i.rootKey,relPath:i.relPath,override:override[i.itemKey]??null}))});
    // One canonical folder per item from here on: preview, plan, engine, receipt hash and registration all agree.
    const targets=mapped.items.map(t=>{
      if(!t.folderPath)return t;
      const folderPath=canonicalTransplantFolder(t.folderPath);
      // A link can also lead into some repository's `.git` inside the root: nothing is made there, not even an empty folder.
      if(/(^|[\\/])\.git([\\/]|$)/i.test(folderPath))return {...t,folderPath,status:'blocked' as const,warnings:[...t.warnings,{code:'TRANSPLANT_RELPATH_GIT_DIR' as const,
        severity:'blocked' as const,message:DEVICE_TRANSPLANT_CODE_TEXT.TRANSPLANT_RELPATH_GIT_DIR!}]};
      if(!t.targetRootPath||transplantFolderInsideRoot(folderPath,t.targetRootPath,deps.platform))return {...t,folderPath};
      return {...t,folderPath,status:'blocked' as const,warnings:[...t.warnings,{code:'TRANSPLANT_TARGET_OUTSIDE_ROOT' as const,severity:'blocked' as const,
        message:DEVICE_TRANSPLANT_CODE_TEXT.TRANSPLANT_TARGET_OUTSIDE_ROOT!}]};
    });
    const byKey=new Map(targets.map(t=>[t.itemKey,t] as const));
    const items:DeviceTransplantPreviewItem[]=[];
    for(const item of manifest.items){
      const target=byKey.get(item.itemKey)!;
      const folderState=await transplantFolderState(runner,target.folderPath,item.repoKey);
      const reason=item.result.status!=='pushed'?'BACKUP_ITEM_NOT_PUSHED':!item.repoKey?'SOURCE_UNRESOLVED':target.status==='blocked'||!target.folderPath?'MAPPING_BLOCKED'
        :FOLDER_SKIP[folderState]??null;
      items.push({itemKey:item.itemKey,name:item.name,backupStatus:item.result.status,backupCode:item.result.code,repoKey:item.repoKey,
        branches:item.branches.length,currentBranch:item.currentBranch,wipBranches:item.worktrees.filter(w=>w.wipRef).length,
        linkedWorktrees:item.worktrees.filter(w=>w.key!=='main').length,secretNames:[...item.ignoredSecretNames],lfs:item.lfs,submodules:item.submodules.length,
        hasMemory:!!item.memoryId,folderPath:target.folderPath,targetRootId:target.targetRootId,relPath:target.relPath,
        mapStatus:target.status,warnings:target.warnings,folderState,selectable:reason===null,reason,defaultInclude:reason===null&&target.status==='ready'});
    }
    return {manifest,roots,targetRoots,mapped,targets,items};
  }

  function checklistFor(manifest:Readonly<DeviceBackupManifest>,keys:ReadonlySet<string>,targets:readonly DeviceTransplantTargetFolder[]):DeviceTransplantChecklistEntry[]{
    return buildTransplantChecklist({sourcePlatform:manifest.platform,targetPlatform:deps.platform,items:manifest.items,includeItemKeys:keys,
      targets:targets.map(t=>({itemKey:t.itemKey,folderPath:t.folderPath,targetRootPath:t.targetRootPath,clearedCommands:t.clearedCommands}))});
  }

  async function importFile(input:Record<string,unknown>){
    if(typeof input.text!=='string')throw invalid('가져올 백업 기록 파일을 고르세요.');
    const manifest=parseImportedManifest(input.text,{allowLocal:deps.allowLocal===true});
    const saved=imports.save(manifest);
    return {imported:importSummary(manifest),saved:saved==='saved'};
  }

  async function preview(input:Record<string,unknown>){
    const {manifest,roots,targetRoots,mapped,items}=await mapping(input);
    return {backup:importSummary(manifest),roots,targetRoots:targetRoots.map(r=>({id:r.id,name:r.name,path:r.path})),
      crossOs:mapped.crossOs,sourcePlatform:mapped.sourcePlatform,targetPlatform:mapped.targetPlatform,items};
  }

  async function plan(input:Record<string,unknown>){
    prune();
    if(plans.size>=MAX_PLANS)throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_TOO_MANY_PLANS','이식 계획이 너무 많습니다. 잠시 후 다시 시도하세요.',429);
    const include=new Set(keyList(input.include,'옮길 프로젝트'));
    const {manifest,targets:mappedTargets,items}=await mapping(input);
    const known=new Map(items.map(i=>[i.itemKey,i] as const));
    for(const key of include){
      const item=known.get(key);
      if(!item)throw invalid('이 백업에 없는 프로젝트를 골랐습니다.');
      if(!item.selectable)throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_NOT_SELECTABLE','옮길 수 없는 프로젝트를 골랐습니다. 미리보기를 다시 확인하세요.',409);
    }
    const planItems:DeviceTransplantPlanItem[]=items.map(i=>include.has(i.itemKey)
      ?{itemKey:i.itemKey,name:i.name,action:'transplant' as const,reason:null,folderPath:i.folderPath,folderState:i.folderState}
      :{itemKey:i.itemKey,name:i.name,action:'skip' as const,reason:i.reason??'NOT_SELECTED',folderPath:i.folderPath,folderState:i.folderState})
      .sort((a,b)=>a.itemKey<b.itemKey?-1:a.itemKey>b.itemKey?1:0);
    if(!planItems.some(i=>i.action==='transplant'))throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_NOTHING_SELECTED','옮길 프로젝트를 하나 이상 고르세요.');
    const planHash=createHash('sha256').update(JSON.stringify({backupId:manifest.backupId,platform:deps.platform,
      items:planItems.map(i=>[i.itemKey,i.action,i.reason,i.folderPath,i.folderState])})).digest('hex');
    const planId=randomUUID(),expiresAt=now().getTime()+DEVICE_TRANSPLANT_PLAN_TTL_MS;
    const targets=mappedTargets.filter(t=>include.has(t.itemKey));
    plans.set(planId,{backupId:manifest.backupId,planHash,items:planItems,targets,expiresAt});
    return {planId,planHash,backupId:manifest.backupId,expiresAt:new Date(expiresAt).toISOString(),items:planItems,
      checklist:checklistFor(manifest,include,targets)};
  }

  /**
   * A clone target that does not exist yet is made empty first: the workspace lease guards an existing folder. Folders
   * this call made are removed again (one by one, never recursively) when they are still empty afterwards, e.g. after
   * CLONE_FAILED or a busy lease; a folder that now holds anything stays.
   */
  async function withLease<T>(folder:string,work:()=>Promise<T>):Promise<T>{
    let made:string|undefined;
    try{lstatSync(folder);}catch(error){if((error as {code?:string})?.code==='ENOENT')made=mkdirSync(folder,{recursive:true});}
    try{return await deps.withLease(folder,work);}
    finally{
      if(made)for(let cursor=folder;;cursor=dirname(cursor)){
        try{rmdirSync(cursor);}catch{break;}
        if(cursor===made||dirname(cursor)===cursor)break;
      }
    }
  }

  /**
   * Steps 4–5 for every `done` or `partial` item this run can place (its folder is the one the receipt hashed). A clone
   * with no work tree yet is not registered: the screen says so and 「이어서 실행」 finishes it first.
   */
  async function register(transplantId:string,manifest:Readonly<DeviceBackupManifest>,targets:readonly DeviceTransplantTargetFolder[],signal:AbortSignal){
    let record=store.read(transplantId);
    if(!record)return;
    const folders=new Map(targets.flatMap(t=>t.folderPath?[[t.itemKey,t.folderPath] as const]:[]));
    for(const receipt of record.items){
      if(signal.aborted)return;
      if(receipt.status!=='done'&&receipt.status!=='partial')continue;
      if(transplantWorkTreeMissing(receipt))continue;
      if(receipt.registration&&receipt.registration.port!=='failed'&&receipt.registration.memory!=='failed')continue;
      const folder=folders.get(receipt.itemKey),item=manifest.items.find(i=>i.itemKey===receipt.itemKey);
      if(!folder||!item||deviceTransplantFolderHash(folder)!==receipt.folderHash)continue;
      let portId:string|null=null,port:DeviceTransplantPortState='failed';
      try{const r=await deps.registerProject({name:item.name,folderPath:folder,githubUrl:transplantGithubWebUrl(item.repoKey)});portId=r.portId;port=r.created?'created':'existing';}
      catch{/* reported as failed; the person adds it from the project list */}
      let memory:DeviceTransplantMemoryState;
      // An existing repository's work tree is never touched, a memory config included.
      if(!item.memoryId)memory='none';
      else if(receipt.mode!=='clone')memory='existing-repository';
      else{
        const memoryId=item.memoryId;
        try{const link=await withLease(folder,async()=>deps.linkMemory(folder,memoryId));memory=link.state==='created'?'linked':link.matches?'tracked':'other';}
        catch{memory='failed';}
      }
      record=await store.setRegistration(transplantId,receipt.itemKey,{portId,port,memory},now().toISOString());
    }
  }

  async function run(input:Record<string,unknown>){
    prune();
    const planId=uuid(input.planId,'이식 계획'),planHash=input.planHash;
    if(typeof planHash!=='string'||!KEY.test(planHash))throw invalid('확인한 이식 계획이 필요합니다.');
    const resume=input.transplantId===undefined?undefined:uuid(input.transplantId,'이어서 실행할 이식 ID');
    const stored=plans.get(planId);
    if(!stored)throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_PLAN_EXPIRED','이식 계획이 만료됐습니다. 미리보기를 다시 확인하세요.',409);
    if(stored.planHash!==planHash)throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_PLAN_MISMATCH','확인한 계획과 지금 계획이 다릅니다. 다시 확인하세요.',409);
    if(closed)throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_SHUTTING_DOWN','앱이 꺼지는 중입니다. 다시 연 뒤 이어서 실행하세요.',503);
    if(running)throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_RUNNING','다른 이식이 진행 중입니다. 끝난 뒤 다시 시도하세요.',409);
    if(resume){
      const existing=store.read(resume);
      if(!existing)throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_NOT_FOUND','이어서 실행할 이식 기록이 없습니다.',404);
      if(existing.backupId!==stored.backupId)throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_BACKUP_MISMATCH','이어서 실행할 이식의 백업이 이 계획과 다릅니다.',409);
    }
    const manifest=manifestOf(stored.backupId);
    // One plan, one run: a second click cannot start the same transplant twice.
    plans.delete(planId);
    const targets=stored.items.filter(i=>i.action==='transplant'&&i.folderPath).map(i=>({itemKey:i.itemKey,folderPath:i.folderPath!}));
    const runner=await deps.runner();
    if(closed)throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_SHUTTING_DOWN','앱이 꺼지는 중입니다. 다시 연 뒤 이어서 실행하세요.',503);
    if(running)throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_RUNNING','다른 이식이 진행 중입니다. 끝난 뒤 다시 시도하세요.',409);
    const transplantId=resume??randomUUID();
    const controller=new AbortController(),scoped=runner.withSignal(controller.signal);
    keepSession(transplantId,{backupId:stored.backupId,targets:stored.targets});
    const done=runDeviceTransplant({runner:scoped,store,resolveSource:deps.resolveSource,withLease,now,signal:controller.signal},
      {manifest:manifest as DeviceBackupManifest,targets,...(resume?{transplantId:resume}:{newTransplantId:transplantId})})
      .then(()=>controller.signal.aborted?undefined:register(transplantId,manifest,stored.targets,controller.signal))
      .then(()=>{failures.delete(transplantId);},error=>{remember(transplantId,error);})
      .finally(()=>{if(running?.transplantId===transplantId)running=null;});
    running={transplantId,done,controller};
    return {transplantId,started:true,projectCount:targets.length};
  }

  function status(input:Record<string,unknown>){
    const transplantId=uuid(input.transplantId,'이식 ID');
    const record:DeviceTransplantRecord|null=store.read(transplantId),active=running?.transplantId===transplantId,failure=failures.get(transplantId)??null;
    if(!record&&!active&&!failure)throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_NOT_FOUND','이식 기록이 없습니다.',404);
    let checklist:DeviceTransplantChecklistEntry[]=[];
    if(record){
      let manifest:Readonly<DeviceBackupManifest>|null=null;
      try{manifest=readImport(record.backupId);}catch{/* the list is advice; a missing import only leaves it out */}
      const keys=new Set(record.items.filter(i=>i.status==='done'||i.status==='partial').map(i=>i.itemKey));
      if(manifest)checklist=checklistFor(manifest,keys,sessions.get(transplantId)?.targets??[]);
    }
    // A record still marked running with no run in this process was interrupted (the app quit): it can be resumed. So can
    // one whose clone never opened a work tree, or whose registration (steps 4–5) an app quit cut short.
    const interrupted=!!record&&record.status==='running'&&!active;
    return {record,running:active,interrupted,resumable:!!record&&!active&&transplantResumable(record,interrupted),failure,checklist};
  }

  /** Step 8 again, read-only: refs against the backup, the project entry, the memory binding. Nothing is written. */
  async function verify(input:Record<string,unknown>){
    const transplantId=uuid(input.transplantId,'이식 ID');
    if(running?.transplantId===transplantId)throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_RUNNING','이식이 끝난 뒤 다시 확인하세요.',409);
    const record=store.read(transplantId);
    if(!record)throw new DeviceTransplantHostError('DEVICE_TRANSPLANT_NOT_FOUND','이식 기록이 없습니다.',404);
    const manifest=manifestOf(record.backupId),runner=await deps.runner();
    const folders=new Map((sessions.get(transplantId)?.targets??[]).flatMap(t=>t.folderPath?[[t.itemKey,t.folderPath] as const]:[]));
    const items:DeviceTransplantVerifyItem[]=[];
    for(const receipt of record.items){
      const base={itemKey:receipt.itemKey,name:receipt.name};
      if(receipt.status!=='done'&&receipt.status!=='partial'){items.push({...base,checked:false,folder:'not-transplanted',refs:null,registered:null,memory:null});continue;}
      const item=manifest.items.find(i=>i.itemKey===receipt.itemKey);
      const registeredFolder=receipt.targetPortId?await deps.projectFolder(receipt.targetPortId):null;
      const candidates=[folders.get(receipt.itemKey),registeredFolder].filter((f):f is string=>!!f);
      const folder=candidates.find(f=>deviceTransplantFolderHash(f)===receipt.folderHash)??null;
      const registered=receipt.targetPortId?registeredFolder!==null&&deviceTransplantFolderHash(registeredFolder)===receipt.folderHash:false;
      if(!item||!folder){items.push({...base,checked:false,folder:'unknown',refs:null,registered,memory:null});continue;}
      const plan=transplantItemPlan(manifest as DeviceBackupManifest,item);
      const read=await runner.text(['for-each-ref','--format=%(refname)%00%(objectname)','refs/heads/',`${plan.prefix}/`],{cwd:folder,timeoutMs:60_000,maxOutputBytes:32*1024*1024});
      const checks=read.code===0?verifyTransplantRefs(plan,parseRefs(read.stdout)):null;
      const failed=checks?checks.filter(c=>!c.ok):null;
      const bound=item.memoryId?deps.memoryIdAt(folder):null;
      // An existing repository was fetched into on purpose without touching its files: no memory there is advice.
      const left=receipt.mode!=='clone'||receipt.registration?.memory==='existing-repository';
      const memory=!item.memoryId?'none':bound===null?(left?'left':'absent'):bound.toLowerCase()===item.memoryId?'match':'other';
      items.push({...base,checked:true,folder:'found',
        refs:checks&&failed?{ok:failed.length===0,total:checks.length,failed:failed.length,codes:[...new Set(failed.map(c=>c.code??'BACKUP_REF_MISSING'))]}:{ok:false,total:0,failed:0,codes:['TARGET_UNREADABLE']},
        registered,memory});
    }
    const ok=items.some(i=>i.checked)&&items.every(i=>!i.checked||!!(i.refs?.ok&&i.registered&&i.memory!=='other'&&i.memory!=='absent'));
    return {transplantId,checkedAt:now().toISOString(),ok,items};
  }

  function exportBackup(input:Record<string,unknown>){
    const backupId=uuid(input.backupId,'백업 ID');
    return exportManifest(backups,backupId,{allowLocal:deps.allowLocal===true});
  }

  async function manage(body:unknown){
    const input=object(body);
    switch(input.op){
      case 'export':return exportBackup(input);
      case 'import':return importFile(input);
      case 'preview':return preview(input);
      case 'plan':return plan(input);
      case 'run':return run(input);
      case 'status':return status(input);
      case 'verify':return verify(input);
      case 'list':return {transplants:store.list(20).map(t=>({...t,interrupted:t.status==='running'&&t.transplantId!==running?.transplantId})),
        running:running?.transplantId??null,imports:imports.list()};
      default:throw invalid('지원하지 않는 기기 이식 요청입니다.');
    }
  }

  return {
    manage,
    /** Tests and shutdown: the transplant in progress, if any. */
    current(){return running;},
    /** App quit: start no transplant, kill the git in progress and wait for the run to leave its lease. */
    async shutdown(){
      closed=true;
      const current=running;
      if(!current)return;
      current.controller.abort();
      await current.done;
    },
  };
}

/** The route. `authorized` must be the app-screen management check; everything else is refused before parsing. */
export async function handleDeviceTransplantRequest(request:Request,host:DeviceTransplantHost,authorized:boolean):Promise<Response>{
  const headers={'Cache-Control':'private, no-store'};
  if(!authorized)return Response.json({success:false,code:'DEVICE_TRANSPLANT_FORBIDDEN',error:'기기 이식은 AgentsToZ 앱 화면에서만 실행할 수 있습니다.'},{status:403,headers});
  let body:unknown;
  try{body=await localManagedJson(request,BODY_BYTES);}
  catch(error){return Response.json({success:false,code:'DEVICE_TRANSPLANT_REQUEST_INVALID',error:error instanceof Error?error.message:'요청 형식을 확인하세요.'},{status:400,headers});}
  try{return Response.json({success:true,...await host.manage(body)},{headers});}
  catch(error){
    if(error instanceof DeviceTransplantHostError)return Response.json({success:false,code:error.code,error:error.message},{status:error.status,headers});
    if(error instanceof DeviceTransplantImportError){
      const status=error.code==='DEVICE_TRANSPLANT_EXPORT_NOT_FOUND'?404:error.code==='DEVICE_TRANSPLANT_EXPORT_NOT_FINISHED'?409:error.code==='DEVICE_TRANSPLANT_EXPORT_INVALID'?422:400;
      // The field is a schema path (key names and indexes), never a value from the file.
      return Response.json({success:false,code:error.code,error:error.message,field:error.field},{status,headers});
    }
    if(error instanceof DeviceBackupManifestError)return Response.json({success:false,code:error.code,error:error.message},{status:error.code==='DEVICE_BACKUP_ID_INVALID'?400:500,headers});
    if(error instanceof DeviceTransplantError||error instanceof DeviceTransplantReceiptError)return Response.json({success:false,code:error.code,error:error.message},{status:/_(INVALID|MISMATCH)$/.test(error.code)?400:500,headers});
    if(error instanceof DeviceGitError)return Response.json({success:false,code:error.code,error:error.message},{status:error.code==='DEVICE_GIT_UNAVAILABLE'?503:500,headers});
    // Anything else may carry a path or git output: the screen gets a fixed sentence.
    return Response.json({success:false,code:'DEVICE_TRANSPLANT_FAILED',error:'기기 이식 요청을 처리하지 못했습니다.'},{status:500,headers});
  }
}
