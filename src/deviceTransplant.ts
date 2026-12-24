import {randomUUID} from 'node:crypto';
import {lstatSync,mkdirSync,opendirSync,realpathSync,statSync} from 'node:fs';
import {dirname,isAbsolute,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {DeviceGitResult,DeviceGitRunner} from './deviceGitRunner';
import type {DeviceBackupManifest,DeviceBackupManifestItem} from './deviceBackupManifest';
import {DEVICE_BACKUP_REF_ROOT,isDeviceBackupRef} from './deviceBackupPush';
import {describeRemoteUrl} from './deviceBackupScan';
import {
  deviceTransplantFolderHash,
  isUnfinishedTransplantClone,
  type DeviceTransplantItemStatus,
  type DeviceTransplantMode,
  type DeviceTransplantReceipt,
  type DeviceTransplantReceiptStore,
  type DeviceTransplantRecord,
  type DeviceTransplantRefCheck,
} from './deviceTransplantReceipts';

/**
 * 기기 이식 엔진 (설계 §3 3단계 clone 또는 fetch, 8단계 검증; 2단계 구현).
 *
 * Input: one item of a validated backup manifest and the absolute folder the path map (another module) chose for it.
 * Per item, by what the folder holds:
 * - absent or empty → `git clone --no-checkout`, fetch the backup's hidden refs (exact refspecs, never `+`), create the
 *   backup's branches, `checkout -b <currentBranch> <sha>`, and set an upstream only where the remote has that branch.
 * - the same repository (its origin is the backup's repository) → **fetch only**. HEAD, the current branch, the index
 *   and the work tree are never touched; only branches that do not exist are created. A local branch at another commit
 *   stays where it is and the backup's commit gets `agentstoz/restore/<backupId 8>/<branch>`. A branch some worktree
 *   has checked out (even unborn) is never created or moved.
 * - anything else → skipped (`TARGET_NOT_EMPTY`). Nothing in a non-empty folder is ever overwritten.
 * Uncommitted work becomes `agentstoz/wip/<seat>/<ts>/<branch>` at the snapshot commit and is never applied. Linked
 * worktrees are not recreated (the checklist names them).
 *
 * Every ref write is a create (`update-ref <ref> <sha> ''`) or, only inside a clone this run made a moment ago and has
 * not checked out yet, a compare-and-swap of the clone's own default branch. There is no reset, clean, stash, force,
 * `-B` or `+` refspec anywhere. Fetches read from the backup's URL, not the `origin` remote, so remote-tracking refs and
 * FETCH_HEAD stay as they were in an existing repository.
 *
 * Receipts are written ahead (`unknown`) before a clone or fetch starts. A later run re-reads an unknown item
 * (`for-each-ref`/`rev-parse`) and never clones over what is on disk; a clone this engine left unfinished (only `.git`,
 * no index) is continued instead of cloned again. Step 8 then reads every restored branch and WIP branch back and
 * compares it with the manifest: any difference makes the item and the run `partial`.
 */
export const DEVICE_TRANSPLANT_RESTORE_ROOT='agentstoz/restore/';
export const DEVICE_TRANSPLANT_WIP_ROOT='agentstoz/wip/';
export const DEVICE_TRANSPLANT_MAX_TARGETS=256;

const SHA=/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SEAT=/^[a-z0-9][a-z0-9-]{0,39}$/;
const WORKTREE_KEY=/^[a-z0-9][a-z0-9-]{0,39}$/;
const ITEM_KEY=/^[0-9a-f]{64}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REMOTE_NAME=/^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CLONE_MS=30*60_000,FETCH_MS=30*60_000,CHECKOUT_MS=10*60_000,READ_MS=60_000,WRITE_MS=60_000;
const FETCH_BATCH=128;
/** Local config that could send a fetch elsewhere or run a program (same list the backup refuses, plus askpass/ssh). */
const UNSAFE_CONFIG='^(url\\..*\\.(insteadof|pushinsteadof)|http\\..*(extraheader|cookiefile|proxy)|credential\\..*|include\\..*|includeif\\..*|core\\.(askpass|sshcommand|gitproxy))$';

export class DeviceTransplantError extends Error {constructor(readonly code:string,message:string){super(message);this.name='DeviceTransplantError';}}

/** Short, plain Korean for each item code (the panel shows these); kept in a module the panel can import. */
export {DEVICE_TRANSPLANT_CODE_TEXT} from './deviceTransplantText';

// ── names ───────────────────────────────────────────────────────────────────

/** A branch name git accepts under refs/heads/ and that can never be read as an option or a revision expression. */
export function isSafeBranchName(name:unknown):name is string{
  if(typeof name!=='string'||!name||name.length>250)return false;
  if(/[\0-\x20\x7f~^:?*[\\]/.test(name)||name.includes('..')||name.includes('@{')||name.includes('//'))return false;
  if(name.startsWith('-')||name.startsWith('/')||name.endsWith('/')||name.endsWith('.')||name==='@'||name==='HEAD')return false;
  return name.split('/').every(part=>part.length>0&&!part.startsWith('.')&&!part.endsWith('.lock'));
}
function backupId8(backupId:string):string{
  const id8=backupId.replace(/-/g,'').slice(0,8).toLowerCase();
  if(!/^[0-9a-f]{8}$/.test(id8))throw new DeviceTransplantError('DEVICE_TRANSPLANT_MANIFEST_INVALID','백업 ID를 확인하세요.');
  return id8;
}
/** `agentstoz/restore/<first 8 hex of backupId>/<branch>`: the backup's commit when the local branch is elsewhere. */
export function restoreBranchName(backupId:string,branch:string):string{
  if(!isSafeBranchName(branch))throw new DeviceTransplantError('DEVICE_TRANSPLANT_BRANCH_INVALID','브랜치 이름을 확인하세요.');
  return `${DEVICE_TRANSPLANT_RESTORE_ROOT}${backupId8(backupId)}/${branch}`;
}
/** Compact UTC time of the backup, as in its ref prefix: YYYYMMDDTHHMMSSZ. */
export function transplantTimestamp(createdAt:string):string{
  const ms=Date.parse(createdAt);
  if(!Number.isFinite(ms))throw new DeviceTransplantError('DEVICE_TRANSPLANT_MANIFEST_INVALID','백업 시각을 확인하세요.');
  return new Date(ms).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
}
/** `agentstoz/wip/<seat>/<ts>/<branch>`; a detached worktree uses `detached-<worktree key>`. Never applied. */
export function wipBranchName(seat:string,createdAt:string,branch:string|null,worktreeKey:string):string{
  if(!SEAT.test(seat))throw new DeviceTransplantError('DEVICE_TRANSPLANT_MANIFEST_INVALID','백업 자리 이름을 확인하세요.');
  if(!WORKTREE_KEY.test(worktreeKey))throw new DeviceTransplantError('DEVICE_TRANSPLANT_MANIFEST_INVALID','워크트리 이름을 확인하세요.');
  const tail=branch??`detached-${worktreeKey}`;
  if(!isSafeBranchName(tail))throw new DeviceTransplantError('DEVICE_TRANSPLANT_BRANCH_INVALID','브랜치 이름을 확인하세요.');
  return `${DEVICE_TRANSPLANT_WIP_ROOT}${seat}/${transplantTimestamp(createdAt)}/${tail}`;
}

// ── source URL ──────────────────────────────────────────────────────────────

export type DeviceTransplantSourceCheck=
  |{ok:true;kind:'github'|'file';url:string}
  |{ok:false;code:'SOURCE_URL_CREDENTIALS'|'SOURCE_URL_UNSUPPORTED'};

/**
 * Where a transplant may read from: `https://github.com/<owner>/<repo>.git` or a `file:///` URL. A URL with a user
 * name or password is refused (and never stored or echoed); so is anything git could read as an option or a helper.
 */
export function checkTransplantSourceUrl(raw:unknown):DeviceTransplantSourceCheck{
  const unsupported={ok:false as const,code:'SOURCE_URL_UNSUPPORTED' as const};
  if(typeof raw!=='string'||!raw||raw.length>2048||/[\0-\x20\x7f]/.test(raw))return unsupported;
  let url:URL;try{url=new URL(raw);}catch{return unsupported;}
  // ssh's `git@` is a login name, not a secret: ssh is simply not a source. An http(s) or file user/password is.
  if(!['https:','http:','file:'].includes(url.protocol))return unsupported;
  if(url.username||url.password||/^[a-z][a-z0-9+.-]*:\/\/[^/]*@/i.test(raw))return {ok:false,code:'SOURCE_URL_CREDENTIALS'};
  if(url.search||url.hash||url.href!==raw)return unsupported;
  if(url.protocol==='https:'&&url.hostname==='github.com'&&!url.port&&/^\/[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*\.git$/.test(url.pathname))
    return {ok:true,kind:'github',url:raw};
  if(url.protocol==='file:'&&!url.host&&raw.startsWith('file:///')&&url.pathname.length>1)return {ok:true,kind:'file',url:raw};
  return unsupported;
}

/** The reviewed clone URL for a `github.com/owner/repo` key, or null for any other key. */
export function githubTransplantSourceUrl(repoKey:string):string|null{
  const m=/^github\.com\/([A-Za-z0-9][A-Za-z0-9_.-]*)\/([A-Za-z0-9][A-Za-z0-9_.-]*)$/.exec(repoKey);
  return m?`https://github.com/${m[1]}/${m[2]}.git`:null;
}

function canonicalPath(path:string):string{
  let out:string;try{out=realpathSync(path);}catch{out=resolve(path);}
  out=out.replace(/[\\/]+$/,'');
  return process.platform==='win32'||process.platform==='darwin'?out.toLowerCase():out;
}

/**
 * Whether an existing folder's remote URL names the backup's repository. GitHub forms (https, ssh, scp-like, with or
 * without `.git`, with credentials in the URL) compare by `owner/repo`, ignoring case; a local repository compares by
 * its resolved folder. Only a boolean leaves this function; the URL itself is never kept.
 */
export function sameTransplantRepository(remoteUrl:string,repoKey:string,sourceUrl:string):boolean{
  const d=describeRemoteUrl(remoteUrl);
  if(d.kind==='github'&&d.repoKey)return d.repoKey.toLowerCase()===repoKey.toLowerCase();
  if(d.kind==='file'&&d.pushUrl&&sourceUrl.startsWith('file:///')){
    try{return canonicalPath(fileURLToPath(d.pushUrl))===canonicalPath(fileURLToPath(sourceUrl));}catch{return false;}
  }
  return false;
}

/** The only fetch shape a transplant sends: create-only copies of the backup's hidden refs, from a reviewed URL. */
export function assertSafeTransplantFetchArgs(args:readonly string[]):void{
  const [fetch,noTags,noPrune,noFetchHead,noSubmodules,separator,url,...refspecs]=args;
  const ok=fetch==='fetch'&&noTags==='--no-tags'&&noPrune==='--no-prune'&&noFetchHead==='--no-write-fetch-head'&&noSubmodules==='--no-recurse-submodules'&&separator==='--'
    &&checkTransplantSourceUrl(url).ok&&refspecs.length>0&&refspecs.length<=FETCH_BATCH
    &&refspecs.every(spec=>{const parts=spec.split(':');return parts.length===2&&parts[0]===parts[1]&&isDeviceBackupRef(parts[0]!);});
  if(!ok)throw new DeviceTransplantError('DEVICE_TRANSPLANT_FETCH_UNSAFE','허용되지 않은 받기 형식입니다. 아무것도 받지 않았습니다.');
}

// ── plan per item ───────────────────────────────────────────────────────────

export interface DeviceTransplantItemPlan {
  backupId:string;prefix:string;seat:string;createdAt:string;
  branches:{name:string;sha:string;ref:string;restore:string;upstream:string|null}[];
  wip:{worktreeKey:string;branch:string;sha:string;ref:string}[];
  /** The old device's main worktree was on a detached commit. */
  detachedHead:{sha:string;ref:string}|null;
  /** The old device's current branch, when the backup carries it. */
  currentBranch:string|null;
  /** The old device had a current branch, but the backup does not carry it (public repository, or an invalid name). */
  currentBranchMissing:boolean;
  /** Every hidden ref to fetch: branches, WIP snapshots and detached heads (linked ones included). */
  fetchRefs:string[];
  invalid:DeviceTransplantRefCheck[];
}

/** Throws unless the manifest's own fields are safe to build ref names from. */
export function assertTransplantManifest(manifest:DeviceBackupManifest):void{
  const ok=!!manifest&&manifest.version===1&&typeof manifest.backupId==='string'&&UUID.test(manifest.backupId)&&typeof manifest.seat==='string'&&SEAT.test(manifest.seat)
    &&typeof manifest.refPrefix==='string'&&isDeviceBackupRef(manifest.refPrefix)&&manifest.refPrefix.startsWith(`${DEVICE_BACKUP_REF_ROOT}${manifest.seat}/`)
    &&Number.isFinite(Date.parse(manifest.createdAt))&&Array.isArray(manifest.items);
  if(!ok)throw new DeviceTransplantError('DEVICE_TRANSPLANT_MANIFEST_INVALID','백업 기록의 형식을 확인하세요.');
}

/** The refs one item will fetch and create. Anything malformed is left out and reported as a failed check. */
export function transplantItemPlan(manifest:DeviceBackupManifest,item:DeviceBackupManifestItem):DeviceTransplantItemPlan{
  const prefix=manifest.refPrefix,invalid:DeviceTransplantRefCheck[]=[];
  const bad=(name:unknown,ref:unknown,expected:unknown,kind:DeviceTransplantRefCheck['kind']='branch')=>invalid.push({kind,name:String(name??'').slice(0,200),ref:String(ref??'').slice(0,300),
    expected:typeof expected==='string'&&SHA.test(expected)?expected:'',actual:null,ok:false,code:'MANIFEST_REF_INVALID'});
  const branches:DeviceTransplantItemPlan['branches']=[],seen=new Set<string>(),fetchRefs=new Set<string>();
  for(const b of Array.isArray(item.branches)?item.branches:[]){
    const ref=`${prefix}/heads/${b?.name}`;
    if(!isSafeBranchName(b?.name)||!SHA.test(String(b?.sha))||b.ref!==ref||!isDeviceBackupRef(ref)||seen.has(b.name)){bad(b?.name,b?.ref,b?.sha);continue;}
    seen.add(b.name);fetchRefs.add(ref);
    const up=typeof b.upstream==='string'?/^origin\/(.+)$/.exec(b.upstream)?.[1]??null:null;
    branches.push({name:b.name,sha:b.sha,ref,restore:restoreBranchName(manifest.backupId,b.name),upstream:up&&isSafeBranchName(up)?up:null});
  }
  const wip:DeviceTransplantItemPlan['wip']=[];let detachedHead:DeviceTransplantItemPlan['detachedHead']=null;
  for(const w of Array.isArray(item.worktrees)?item.worktrees:[]){
    const keyOk=typeof w?.key==='string'&&WORKTREE_KEY.test(w.key);
    if(w?.detachedRef){
      const ref=`${prefix}/detached/${w.key}`;
      if(keyOk&&w.detachedRef===ref&&SHA.test(String(w.head))&&isDeviceBackupRef(ref)){fetchRefs.add(ref);if(w.key==='main')detachedHead={sha:w.head!,ref};}
      else bad(`detached-${w.key}`,w.detachedRef,w.head);
    }
    if(w?.wipRef||w?.wip){
      const ref=`${prefix}/wip/${w.key}`;
      if(!keyOk||w.wipRef!==ref||!SHA.test(String(w.wip))||!isDeviceBackupRef(ref)||(w.branch!==null&&!isSafeBranchName(w.branch))){bad(w?.branch??`detached-${w?.key}`,w?.wipRef,w?.wip,'wip');continue;}
      fetchRefs.add(ref);
      wip.push({worktreeKey:w.key,branch:wipBranchName(manifest.seat,manifest.createdAt,w.branch,w.key),sha:w.wip!,ref});
    }
  }
  const current=item.currentBranch;
  const carried=isSafeBranchName(current)&&branches.some(b=>b.name===current);
  return {backupId:manifest.backupId,prefix,seat:manifest.seat,createdAt:manifest.createdAt,branches,wip,detachedHead,
    currentBranch:carried?current:null,currentBranchMissing:current!==null&&current!==undefined&&!carried,fetchRefs:[...fetchRefs],invalid};
}

// ── deps and inputs ─────────────────────────────────────────────────────────

/** git `-c` pairs and child-only variables that let one clone or fetch read with a GitHub login. Never argv text or a URL. */
export interface DeviceTransplantCredential {config:string[];env:Record<string,string>}
/**
 * Where to read one item from. `withCredential` runs one clone or fetch inside the login's own scope (the token is read,
 * checked and handed over only for that call, then dropped); `run(undefined)` reads without a login.
 */
export interface DeviceTransplantSource {url:string;withCredential?<T>(run:(credential:DeviceTransplantCredential|undefined)=>Promise<T>):Promise<T>}
export type DeviceTransplantSourceResolver=(item:DeviceBackupManifestItem,manifest:DeviceBackupManifest)=>Promise<DeviceTransplantSource|{skip:string}>;
/** The default resolver: a GitHub key becomes its reviewed https URL (no credential); anything else is unresolved. */
export const githubTransplantSource:DeviceTransplantSourceResolver=async item=>{
  const url=item.repoKey?githubTransplantSourceUrl(item.repoKey):null;
  return url?{url}:{skip:'SOURCE_UNRESOLVED'};
};

/** The mapped folder for one backup item (from the path map). */
export interface DeviceTransplantTarget {itemKey:string;folderPath:string}

export interface DeviceTransplantDeps {
  runner:DeviceGitRunner;
  store:DeviceTransplantReceiptStore;
  resolveSource:DeviceTransplantSourceResolver;
  /** The folder's workspace lease. Throws with code WORKSPACE_LEASE_BUSY when another task holds it. */
  withLease?<T>(folder:string,work:()=>Promise<T>):Promise<T>;
  now?:()=>Date;
  /** App shutdown. `runner` should be the same signal's {@link DeviceGitRunner.withSignal}. */
  signal?:AbortSignal;
  /** Progress for a screen; never awaited for correctness. */
  onItem?(receipt:DeviceTransplantReceipt):void;
  /** This device's OS (default: this process). Windows clones and checkouts get `core.longpaths`. */
  platform?:NodeJS.Platform;
}
export interface DeviceTransplantRunInput {
  manifest:DeviceBackupManifest;
  targets:readonly DeviceTransplantTarget[];
  /** Resume this transplant: done items are skipped, unknown ones are re-read first. */
  transplantId?:string;
  /** The ID a new transplant gets. Default: a random UUID. */
  newTransplantId?:string;
}

class TransplantAbortedError extends Error {readonly code='TRANSPLANT_INTERRUPTED';constructor(){super('앱이 꺼지는 중이라 이식을 멈췄습니다.');this.name='TransplantAbortedError';}}

// ── target inspection ───────────────────────────────────────────────────────

type TargetState=
  |{kind:'absent'}|{kind:'empty'}|{kind:'not-folder'}|{kind:'unreadable'}
  |{kind:'foreign'}|{kind:'broken-git'}|{kind:'unsafe-config'}
  |{kind:'repo';onlyGitDir:boolean;indexMissing:boolean};

function folderEntries(folder:string,max:number):string[]{
  const dir=opendirSync(folder),out:string[]=[];
  try{for(let entry=dir.readSync();entry&&out.length<max;entry=dir.readSync())out.push(entry.name);}finally{dir.closeSync();}
  return out;
}
function entryExists(path:string):boolean{try{lstatSync(path);return true;}catch{return false;}}

async function inspectTarget(runner:DeviceGitRunner,folder:string,repoKey:string,sourceUrl:string):Promise<TargetState>{
  let st;
  try{st=lstatSync(folder);}catch(error){return (error as {code?:string})?.code==='ENOENT'?{kind:'absent'}:{kind:'unreadable'};}
  if(st.isSymbolicLink()||!st.isDirectory())return {kind:'not-folder'};
  let first:string[];try{first=folderEntries(folder,2);}catch{return {kind:'unreadable'};}
  if(!first.length)return {kind:'empty'};
  // Only a repository whose own top level is this folder can be "the same repository"; a parent's does not count.
  if(!entryExists(join(folder,'.git')))return {kind:'foreign'};
  const read=(args:string[])=>runner.text(args,{cwd:folder,timeoutMs:READ_MS,maxOutputBytes:1024*1024});
  const top=await read(['rev-parse','--show-toplevel']);
  if(top.code!==0||!top.stdout.trim()||canonicalPath(top.stdout.trim())!==canonicalPath(folder))return {kind:'broken-git'};
  const unsafe=await read(['config','--local','--includes','--name-only','--get-regexp',UNSAFE_CONFIG]);
  if(unsafe.code===0&&unsafe.stdout.trim())return {kind:'unsafe-config'};
  if(unsafe.code!==1&&unsafe.code!==0)return {kind:'unreadable'};
  const listed=await read(['remote']);
  const names=listed.code===0?listed.stdout.split(/\r?\n/).map(s=>s.trim()).filter(Boolean):[];
  const name=names.includes('origin')?'origin':names.length===1?names[0]!:null;
  if(!name||!REMOTE_NAME.test(name))return {kind:'foreign'};
  const urls=await read(['remote','get-url','--all',name]);
  const list=urls.code===0?urls.stdout.split(/\r?\n/).map(s=>s.trim()).filter(Boolean):[];
  if(list.length!==1||!sameTransplantRepository(list[0]!,repoKey,sourceUrl))return {kind:'foreign'};
  const indexPath=(await read(['rev-parse','--git-path','index'])).stdout.trim();
  const indexMissing=!!indexPath&&!entryExists(isAbsolute(indexPath)?indexPath:resolve(folder,indexPath));
  return {kind:'repo',onlyGitDir:first.length===1,indexMissing};
}

/**
 * Whether `folder` (or, while it does not exist yet, its nearest existing parent) lies inside a git directory. Links are
 * followed, so a linked parent or a Windows short name (`GIT~1`) that leads into some repository's `.git` is caught.
 */
async function insideGitDir(runner:DeviceGitRunner,folder:string):Promise<boolean>{
  let cursor=folder;
  for(;;){
    try{if(statSync(cursor).isDirectory())break;}catch{/* not there yet: look at its parent */}
    const parent=dirname(cursor);
    if(parent===cursor)return false;
    cursor=parent;
  }
  const r=await runner.text(['rev-parse','--is-inside-git-dir'],{cwd:cursor,timeoutMs:READ_MS,maxOutputBytes:4096});
  return r.code===0&&r.stdout.trim()==='true';
}

// ── git steps ───────────────────────────────────────────────────────────────

function parseRefs(stdout:string):Map<string,string>{
  const out=new Map<string,string>();
  for(const line of stdout.split('\n')){const [ref,sha]=line.split('\0');if(ref&&sha&&SHA.test(sha.trim()))out.set(ref,sha.trim());}
  return out;
}

/**
 * Branch names as this file system sees them. On a case-insensitive disk (macOS, Windows, or `core.ignorecase`),
 * `Feature` and a packed `feature` are one file: creating the first would shadow, and so move, the second.
 */
export function transplantRefKey(ref:string,ignoreCase:boolean):string{return ignoreCase?ref.normalize('NFC').toLowerCase():ref;}
function headKeys(refs:ReadonlyMap<string,string>,extra:Iterable<string>,ignoreCase:boolean):Set<string>{
  const out=new Set<string>();
  for(const ref of refs.keys())if(ref.startsWith('refs/heads/'))out.add(transplantRefKey(ref,ignoreCase));
  for(const ref of extra)out.add(transplantRefKey(ref,ignoreCase));
  return out;
}

class ItemGit {
  constructor(private readonly runner:DeviceGitRunner,readonly cwd:string,private readonly signal:AbortSignal|undefined,private readonly extraConfig:readonly string[]=[]){}
  private check(r:DeviceGitResult){if(r.aborted||this.signal?.aborted)throw new TransplantAbortedError();return r;}
  async read(args:string[],maxOutputBytes=1024*1024){
    const r=this.check(await this.runner.run(args,{cwd:this.cwd,timeoutMs:READ_MS,maxOutputBytes}));
    return {code:r.code,stdout:r.stdout.toString('utf8')};
  }
  async refs(prefixes:string[]):Promise<Map<string,string>|null>{
    const r=await this.read(['for-each-ref','--format=%(refname)%00%(objectname)',...prefixes],32*1024*1024);
    return r.code===0?parseRefs(r.stdout):null;
  }
  async symbolicHead():Promise<string|null>{const r=await this.read(['symbolic-ref','-q','HEAD']);return r.code===0?r.stdout.trim()||null:null;}
  async headSha():Promise<string|null>{const r=await this.read(['rev-parse','--verify','-q','HEAD^{commit}']);const v=r.stdout.trim();return r.code===0&&SHA.test(v)?v:null;}
  async indexPresent():Promise<boolean>{
    const p=(await this.read(['rev-parse','--git-path','index'])).stdout.trim();
    return !!p&&entryExists(isAbsolute(p)?p:resolve(this.cwd,p));
  }
  /** Branches some worktree has checked out (unborn ones included): never created or moved here. */
  async checkedOutBranches():Promise<Set<string>|null>{
    const r=await this.read(['worktree','list','--porcelain'],4*1024*1024);
    if(r.code!==0)return null;
    const out=new Set<string>();
    for(const line of r.stdout.split('\n'))if(line.startsWith('branch '))out.add(line.slice(7).trim());
    const head=await this.symbolicHead();if(head)out.add(head);
    return out;
  }
  /** Create `ref` at `sha` only if it does not exist (`''` as the old value). */
  async createRef(ref:string,sha:string,message:string):Promise<boolean>{
    if(!ref.startsWith('refs/heads/')||!SHA.test(sha))return false;
    const r=this.check(await this.runner.run(['update-ref','-m',message,ref,sha,''],{cwd:this.cwd,timeoutMs:WRITE_MS,maxOutputBytes:64*1024}));
    return r.code===0;
  }
  /** Compare-and-swap: move `ref` from exactly `from` to `to`. Used only on a fresh clone's own default branch. */
  async moveRef(ref:string,to:string,from:string,message:string):Promise<boolean>{
    if(!ref.startsWith('refs/heads/')||!SHA.test(to)||!SHA.test(from))return false;
    const r=this.check(await this.runner.run(['update-ref','-m',message,ref,to,from],{cwd:this.cwd,timeoutMs:WRITE_MS,maxOutputBytes:64*1024}));
    return r.code===0;
  }
  /** Whether this repository folds branch names: the platform's file system, or the repository's own `core.ignorecase`. */
  async ignoreCase(platform:NodeJS.Platform):Promise<boolean>{
    if(platform==='darwin'||platform==='win32')return true;
    const r=await this.read(['config','--bool','core.ignorecase']);
    return r.code===0&&r.stdout.trim()==='true';
  }
  /** Copy the backup's hidden refs that are not here yet. A ref already here is never fetched again (no fast-forward). */
  async fetchMissing(source:DeviceTransplantSource,refs:readonly string[],have:ReadonlyMap<string,string>):Promise<void>{
    const missing=refs.filter(ref=>!have.has(ref));
    const fetch=async(batch:string[])=>{
      const args=['fetch','--no-tags','--no-prune','--no-write-fetch-head','--no-recurse-submodules','--',source.url,...batch.map(ref=>`${ref}:${ref}`)];
      assertSafeTransplantFetchArgs(args);
      const r=this.check(await withTransplantCredential(source,credential=>this.runner.run(args,{cwd:this.cwd,network:'remote',timeoutMs:FETCH_MS,maxOutputBytes:1024*1024,
        config:[...this.extraConfig,...credential?.config??[]],credentialEnv:credential?.env})));
      return r.code===0;
    };
    for(let i=0;i<missing.length;i+=FETCH_BATCH){
      const batch=missing.slice(i,i+FETCH_BATCH);
      // One missing ref fails the whole fetch: then each ref alone, so the others still arrive. Step 8 reports the rest.
      if(!await fetch(batch)&&batch.length>1)for(const ref of batch)await fetch([ref]);
    }
  }
  async run(args:string[],timeoutMs=CHECKOUT_MS){
    const r=this.check(await this.runner.run(args,{cwd:this.cwd,timeoutMs,maxOutputBytes:1024*1024,config:this.extraConfig}));
    return r.code===0;
  }
}

/** One clone or fetch inside the source's login scope, or without a login. */
function withTransplantCredential<T>(source:DeviceTransplantSource,run:(credential:DeviceTransplantCredential|undefined)=>Promise<T>):Promise<T>{
  return source.withCredential?source.withCredential(run):run(undefined);
}

// ── verification (step 8) ───────────────────────────────────────────────────

/**
 * Read back every branch, restore branch and WIP branch the plan stands for, and compare with the manifest. With
 * `ignoreCase`, a branch that could not be made because another differs from it only by case says so.
 */
export function verifyTransplantRefs(plan:DeviceTransplantItemPlan,refs:ReadonlyMap<string,string>,options:{ignoreCase?:boolean}={}):DeviceTransplantRefCheck[]{
  const checks:DeviceTransplantRefCheck[]=[...plan.invalid];
  const folded=options.ignoreCase?headKeys(refs,[],true):null;
  const caseTaken=(ref:string)=>!!folded&&!refs.has(ref)&&folded.has(transplantRefKey(ref,true));
  for(const b of plan.branches){
    const local=refs.get(`refs/heads/${b.name}`),restore=refs.get(`refs/heads/${b.restore}`),fetched=refs.get(b.ref);
    if(local===b.sha)checks.push({kind:'branch',name:b.name,ref:`refs/heads/${b.name}`,expected:b.sha,actual:local,ok:true,code:null});
    else if(restore===b.sha)checks.push({kind:'restore',name:b.name,ref:`refs/heads/${b.restore}`,expected:b.sha,actual:restore,ok:true,code:null});
    else{
      const code=fetched!==b.sha?'BACKUP_REF_MISSING':restore!==undefined?'RESTORE_BRANCH_CONFLICT'
        :caseTaken(`refs/heads/${b.name}`)||caseTaken(`refs/heads/${b.restore}`)?'BRANCH_CASE_CONFLICT':'BRANCH_NOT_CREATED';
      const kind=local!==undefined||restore!==undefined?'restore':'branch';
      checks.push({kind,name:b.name,ref:`refs/heads/${kind==='restore'?b.restore:b.name}`,expected:b.sha,actual:(kind==='restore'?restore:local)??null,ok:false,code});
    }
  }
  for(const w of plan.wip){
    const actual=refs.get(`refs/heads/${w.branch}`),fetched=refs.get(w.ref);
    const code=actual===w.sha?null:fetched!==w.sha?'BACKUP_REF_MISSING':actual!==undefined?'WIP_BRANCH_CONFLICT'
      :caseTaken(`refs/heads/${w.branch}`)?'BRANCH_CASE_CONFLICT':'WIP_BRANCH_NOT_CREATED';
    checks.push({kind:'wip',name:w.worktreeKey,ref:`refs/heads/${w.branch}`,expected:w.sha,actual:actual??null,ok:code===null,code});
  }
  return checks;
}

async function readHead(git:ItemGit,plan:DeviceTransplantItemPlan):Promise<NonNullable<DeviceTransplantReceipt['head']>>{
  const [symbolic,sha,index]=[await git.symbolicHead(),await git.headSha(),await git.indexPresent()];
  if(plan.currentBranch){
    const expected=plan.branches.find(b=>b.name===plan.currentBranch)!.sha;
    const ok=symbolic===`refs/heads/${plan.currentBranch}`&&sha===expected&&index;
    return {branch:plan.currentBranch,expected,actual:sha,ok,code:ok?null:index?'HEAD_MISMATCH':'CHECKOUT_FAILED'};
  }
  if(plan.currentBranchMissing)return {branch:null,expected:null,actual:sha,ok:false,code:'CURRENT_BRANCH_NOT_IN_BACKUP'};
  if(plan.detachedHead){
    const ok=symbolic===null&&sha===plan.detachedHead.sha&&index;
    return {branch:null,expected:plan.detachedHead.sha,actual:sha,ok,code:ok?null:index?'HEAD_MISMATCH':'CHECKOUT_FAILED'};
  }
  return {branch:null,expected:null,actual:sha,ok:true,code:null};
}

// ── one item ────────────────────────────────────────────────────────────────

export interface DeviceTransplantItemContext {transplantId:string;manifest:DeviceBackupManifest;previous:DeviceTransplantReceipt|null}

/** Transplant one backup item into one folder. Never throws for this item's own failure; returns its receipt. */
export async function transplantItem(deps:DeviceTransplantDeps,ctx:DeviceTransplantItemContext,item:DeviceBackupManifestItem,target:DeviceTransplantTarget):Promise<DeviceTransplantReceipt>{
  const now=()=>(deps.now?.()??new Date()).toISOString();
  const stamp=now(),folder=target.folderPath,previous=ctx.previous,folderHash=deviceTransplantFolderHash(folder);
  const platform=deps.platform??process.platform;
  // An unknown outcome stays unknown until this run has looked at the folder again: what it already knows (mode, phase)
  // is kept, so stopping early (busy lease, app quit) never turns "a clone may be on disk" into "nothing happened".
  const inherited=previous?.status==='unknown'&&previous.folderHash===folderHash?previous:null;
  let receipt:DeviceTransplantReceipt={itemKey:target.itemKey,name:String(item?.name??'').slice(0,200),repoKey:item?.repoKey??null,
    folderHash,status:inherited?'unknown':'failed',code:null,mode:inherited?.mode??null,phase:inherited?.phase??'checking',checks:[],head:null,
    createdBranches:inherited?.createdBranches??0,restoreBranches:inherited?.restoreBranches??0,wipBranches:inherited?.wipBranches??0,
    startedAt:stamp,updatedAt:stamp,verifiedAt:null,targetPortId:previous?.targetPortId??null,truncated:false};
  const settle=(status:DeviceTransplantItemStatus,code:string|null,extra:Partial<DeviceTransplantReceipt>={}):DeviceTransplantReceipt=>
    (receipt={...receipt,...extra,status,code,updatedAt:now()});
  /** A stop before this run read the folder: an inherited unknown stays unknown. */
  const early=(status:DeviceTransplantItemStatus,code:string,extra:Partial<DeviceTransplantReceipt>={})=>settle(receipt.status==='unknown'?'unknown':status,code,extra);
  const writeAhead=async(patch:Partial<DeviceTransplantReceipt>)=>{
    receipt={...receipt,...patch,status:'unknown',code:null,updatedAt:now()};
    await deps.store.record(ctx.transplantId,receipt);
  };
  const stopped=()=>{if(deps.signal?.aborted)throw new TransplantAbortedError();};

  if(!isAbsolute(folder)||/[\0\r\n]/.test(folder))return early('skipped','TARGET_PATH_INVALID');
  if(item.result?.status!=='pushed')return early('skipped','BACKUP_ITEM_NOT_PUSHED');
  if(!item.repoKey)return early('skipped','SOURCE_UNRESOLVED');
  const plan=transplantItemPlan(ctx.manifest,item);
  // Nothing valid to fetch: nothing can arrive, so a malformed manifest is a failure rather than a partial.
  if(!plan.fetchRefs.length)return plan.invalid.length?early('failed','MANIFEST_REF_INVALID',{checks:plan.invalid}):early('skipped','NOTHING_TO_TRANSPLANT');
  let source:DeviceTransplantSource|{skip:string};
  try{source=await deps.resolveSource(item,ctx.manifest);}catch{return early('failed','SOURCE_UNRESOLVED');}
  if('skip' in source)return early('skipped',/^[A-Z0-9_]{1,64}$/.test(source.skip)?source.skip:'SOURCE_UNRESOLVED');
  const checked=checkTransplantSourceUrl(source.url);
  // The URL is never stored or echoed: a refused one leaves only its code.
  if(!checked.ok)return early('failed',checked.code);
  if(describeRemoteUrl(checked.url).repoKey?.toLowerCase()!==item.repoKey.toLowerCase())return early('failed','SOURCE_REPO_MISMATCH');
  const src:DeviceTransplantSource={url:checked.url,...(source.withCredential?{withCredential:source.withCredential.bind(source)}:{})};
  // A Windows path past MAX_PATH is still cloned and checked out; the person turns core.longpaths on for later use.
  const extraConfig=platform==='win32'?['core.longpaths=true']:[];
  const git=new ItemGit(deps.runner,folder,deps.signal,extraConfig);
  const message=`agentstoz transplant ${backupId8(plan.backupId)}`;

  /** Create missing branches, restore branches for diverged ones, and WIP branches. `cloneDefault` only inside a fresh clone. */
  const writeRefs=async(protectedRefs:ReadonlySet<string>,cloneDefault:{name:string;trackingSha:string|null}|null,deferCurrent:boolean)=>{
    const refs=await git.refs(['refs/heads/',`${plan.prefix}/`,...(cloneDefault?['refs/remotes/origin/']:[])]);
    if(!refs)throw Object.assign(new Error('refs'),{code:'TARGET_UNREADABLE'});
    const ignoreCase=await git.ignoreCase(platform);
    // Every branch name already taken here, as the disk compares names. Never create one that the disk would merge with another.
    const taken=headKeys(refs,protectedRefs,ignoreCase),key=(ref:string)=>transplantRefKey(ref,ignoreCase);
    const created:string[]=[];
    for(const b of plan.branches){
      stopped();
      if(refs.get(b.ref)!==b.sha)continue;// not fetched: step 8 reports it
      const head=`refs/heads/${b.name}`,local=refs.get(head);
      if(local===b.sha)continue;
      const free=local===undefined&&!protectedRefs.has(head)&&!taken.has(key(head));
      // The current branch of a fresh clone is made by `checkout -b` below (unless it is the clone's own default).
      if(deferCurrent&&b.name===plan.currentBranch&&free&&b.name!==cloneDefault?.name)continue;
      if(free){
        if(await git.createRef(head,b.sha,message)){receipt.createdBranches++;created.push(b.name);taken.add(key(head));}
        continue;
      }
      // A fresh clone's default branch, still exactly where the clone put it and never checked out, is ours to move.
      if(cloneDefault&&b.name===cloneDefault.name&&local!==undefined&&local===cloneDefault.trackingSha){
        if(await git.moveRef(head,b.sha,local,message))continue;
      }
      const restore=`refs/heads/${b.restore}`;
      if(refs.get(restore)===b.sha)continue;
      if(refs.get(restore)===undefined&&!taken.has(key(restore))&&await git.createRef(restore,b.sha,message)){receipt.restoreBranches++;taken.add(key(restore));}
    }
    for(const w of plan.wip){
      stopped();
      const ref=`refs/heads/${w.branch}`;
      if(refs.get(w.ref)!==w.sha||refs.get(ref)!==undefined||taken.has(key(ref)))continue;
      if(await git.createRef(ref,w.sha,message)){receipt.wipBranches++;taken.add(key(ref));}
    }
    return {created,ignoreCase};
  };
  const finishWith=async(mode:DeviceTransplantMode,headCheck:boolean)=>{
    const refs=await git.refs(['refs/heads/',`${plan.prefix}/`]);
    if(!refs)return settle('partial','TARGET_UNREADABLE',{mode});
    const checks=verifyTransplantRefs(plan,refs,{ignoreCase:await git.ignoreCase(platform)});
    const head=headCheck?await readHead(git,plan):null;
    // A HEAD with no index reads as "every file deleted": whatever the mode, that folder is never called done.
    const checkoutMissing=!await git.indexPresent()&&await git.headSha()!==null;
    const failed=(checkoutMissing?'CHECKOUT_MISSING':null)??checks.find(c=>!c.ok)?.code??(head&&!head.ok?head.code:null);
    return settle(failed?'partial':'done',failed,{mode,checks,head,phase:'verified',verifiedAt:now()});
  };

  /** Steps after `git clone --no-checkout`: fetch, branches, checkout, upstreams, verify. Also continues an unfinished clone. */
  const afterClone=async()=>{
    await writeAhead({mode:'clone',phase:'fetch-started'});
    const have=await git.refs([`${plan.prefix}/`]);
    if(!have)return settle('unknown','TARGET_UNREADABLE');
    await git.fetchMissing(src,plan.fetchRefs,have);
    stopped();
    await writeAhead({phase:'fetched'});
    const symbolic=await git.symbolicHead();
    const headName=symbolic?.startsWith('refs/heads/')?symbolic.slice(11):null;
    const defaultName=isSafeBranchName(headName)?headName:null;
    const tracking=defaultName?(await git.refs([`refs/remotes/origin/${defaultName}`]))?.get(`refs/remotes/origin/${defaultName}`)??null:null;
    const {created,ignoreCase}=await writeRefs(new Set(),defaultName?{name:defaultName,trackingSha:tracking}:null,true);
    await writeAhead({phase:'refs-written'});
    // Checkout: the old device's current branch, else its detached commit, else the clone's default branch.
    const current=plan.currentBranch?plan.branches.find(b=>b.name===plan.currentBranch)!:null;
    const fetched=await git.refs(['refs/heads/',`${plan.prefix}/`]);
    if(!fetched)return settle('unknown','TARGET_UNREADABLE');
    const taken=headKeys(fetched,[],ignoreCase);
    let checkedOut=false;
    if(current&&fetched.get(current.ref)===current.sha){
      const head=`refs/heads/${current.name}`,local=fetched.get(head);
      // A name the disk would merge with another branch is not made here: step 8 reports it, the default branch opens.
      if(local===undefined&&!taken.has(transplantRefKey(head,ignoreCase))){
        if(await git.run(['checkout','--quiet','--no-recurse-submodules','-b',current.name,current.sha])){receipt.createdBranches++;created.push(current.name);checkedOut=true;}
      }else if(local===current.sha)checkedOut=await git.run(['checkout','--quiet','--no-recurse-submodules',current.name,'--']);
    }else if(!plan.currentBranch&&!plan.currentBranchMissing&&plan.detachedHead&&fetched.get(plan.detachedHead.ref)===plan.detachedHead.sha){
      checkedOut=await git.run(['checkout','--quiet','--no-recurse-submodules','--detach',plan.detachedHead.sha]);
    }
    if(!checkedOut&&!await git.indexPresent()&&defaultName&&fetched.has(`refs/heads/${defaultName}`)){
      // Nothing of the backup opened: open the default branch so the folder is not left as a bare `.git`.
      await git.run(['checkout','--quiet','--no-recurse-submodules',defaultName,'--']);
    }
    // Upstreams only for branches this run made, and only where the remote has that branch.
    const remote=await git.refs(['refs/remotes/origin/'])??new Map<string,string>();
    for(const name of created){
      stopped();
      const b=plan.branches.find(x=>x.name===name);if(!b)continue;
      const up=b.upstream??b.name;
      if(remote.has(`refs/remotes/origin/${up}`))await git.run(['branch','--quiet',`--set-upstream-to=origin/${up}`,b.name],WRITE_MS);
    }
    await writeAhead({phase:'checked-out'});
    return finishWith('clone',true);
  };

  /** A clone this engine made (in this or an earlier transplant) and has not finished checking out. */
  const engineClone=()=>isUnfinishedTransplantClone(previous,folderHash)||deps.store.unfinishedCloneAt(folderHash);

  const work=async():Promise<DeviceTransplantReceipt>=>{
    const state=await inspectTarget(deps.runner,folder,item.repoKey!,src.url);
    stopped();
    const sameFolder=previous?.folderHash===folderHash;
    // An unknown outcome is re-read first: when everything the backup holds is already here, nothing else runs.
    if(previous?.status==='unknown'&&sameFolder&&state.kind==='repo'&&!(state.onlyGitDir&&state.indexMissing)){
      const refs=await git.refs(['refs/heads/',`${plan.prefix}/`]);
      if(refs&&verifyTransplantRefs(plan,refs,{ignoreCase:await git.ignoreCase(platform)}).every(c=>c.ok)){
        const head=previous.mode==='clone'?await readHead(git,plan):null;
        if(!head||head.ok)return finishWith(previous.mode??'fetch',previous.mode==='clone');
      }
    }
    switch(state.kind){
      case 'absent':case 'empty':{
        // Never clone into a repository's own `.git` (a Windows short name such as GIT~1 can point there, so can a link).
        if(await insideGitDir(deps.runner,folder))return settle('skipped','TARGET_INSIDE_GIT_DIR');
        stopped();
        await writeAhead({mode:'clone',phase:'clone-started'});
        const parent=dirname(folder);
        try{mkdirSync(parent,{recursive:true});}catch{return settle('failed','CLONE_FAILED');}
        const r=await withTransplantCredential(src,credential=>deps.runner.run(['clone','--no-checkout','--origin','origin','--',src.url,folder],
          {cwd:parent,network:'remote',timeoutMs:CLONE_MS,maxOutputBytes:1024*1024,config:[...extraConfig,...credential?.config??[]],credentialEnv:credential?.env}));
        if(r.aborted||deps.signal?.aborted)throw new TransplantAbortedError();
        if(r.spawnFailed)return settle('failed','GIT_UNAVAILABLE');
        if(r.code!==0){
          // git removes what it made when it fails on its own; a killed clone may leave a partial folder: unknown.
          const after=await inspectTarget(deps.runner,folder,item.repoKey!,src.url);
          return after.kind==='absent'||after.kind==='empty'?settle('failed','CLONE_FAILED'):settle('unknown','CLONE_OUTCOME_UNKNOWN');
        }
        await writeAhead({phase:'cloned'});
        return afterClone();
      }
      case 'repo':{
        // Only `.git` and no index: a clone that never checked out. Continued only when a receipt says this engine made
        // it; anything else (the person's own `clone --no-checkout`) is left alone, never fetched into and never "done".
        if(state.onlyGitDir&&state.indexMissing)return engineClone()?afterClone():settle('skipped','TARGET_INCOMPLETE_CLONE');
        // A clone an earlier run finished checking out keeps its mode and HEAD check; a person's own repository has none.
        const mode:DeviceTransplantMode=sameFolder&&previous?.mode==='clone'?'clone':'fetch';
        await writeAhead({mode,phase:'fetch-started'});
        const protectedRefs=await git.checkedOutBranches();
        if(!protectedRefs)return settle('failed','TARGET_UNREADABLE');
        const have=await git.refs([`${plan.prefix}/`]);
        if(!have)return settle('failed','TARGET_UNREADABLE');
        await git.fetchMissing(src,plan.fetchRefs,have);
        stopped();
        await writeAhead({phase:'fetched'});
        await writeRefs(protectedRefs,null,false);
        await writeAhead({phase:'refs-written'});
        return finishWith(mode,mode==='clone');
      }
      case 'broken-git':
        return settle('skipped',isUnfinishedTransplantClone(previous,folderHash)?'TARGET_INCOMPLETE_CLONE':'TARGET_NOT_EMPTY');
      case 'foreign':return settle('skipped','TARGET_NOT_EMPTY');
      case 'not-folder':return settle('skipped','TARGET_NOT_FOLDER');
      case 'unsafe-config':return settle('skipped','TARGET_UNSAFE_CONFIG');
      case 'unreadable':return settle('failed','TARGET_UNREADABLE');
    }
  };

  try{
    return await (deps.withLease?deps.withLease(folder,work):work());
  }catch(error){
    // Interrupted: a receipt written ahead (or inherited) stays unknown, so the next run re-reads instead of cloning again.
    if(error instanceof TransplantAbortedError||deps.signal?.aborted)return early('skipped','TRANSPLANT_INTERRUPTED');
    if((error as {code?:unknown})?.code==='WORKSPACE_LEASE_BUSY')return early('skipped','LOCK_BUSY');
    const code=(error as {code?:unknown})?.code==='TARGET_UNREADABLE'?'TARGET_UNREADABLE':'TRANSPLANT_FAILED';
    return early('failed',code);
  }
}

// ── the run ─────────────────────────────────────────────────────────────────

/** complete: every item done. partial: something arrived (or may have). failed: nothing did. */
export function overallTransplantStatus(items:readonly DeviceTransplantReceipt[]):'complete'|'partial'|'failed'{
  if(items.length&&items.every(i=>i.status==='done'))return 'complete';
  return items.some(i=>i.status==='done'||i.status==='partial'||i.status==='unknown')?'partial':'failed';
}

/** Run (or resume) one transplant. Returns the final record; it stays `running` when app shutdown stopped it. */
export async function runDeviceTransplant(deps:DeviceTransplantDeps,input:DeviceTransplantRunInput):Promise<DeviceTransplantRecord>{
  assertTransplantManifest(input.manifest);
  const manifest=input.manifest,now=()=>(deps.now?.()??new Date()).toISOString();
  if(!Array.isArray(input.targets)||!input.targets.length||input.targets.length>DEVICE_TRANSPLANT_MAX_TARGETS
    ||!input.targets.every(t=>typeof t?.itemKey==='string'&&ITEM_KEY.test(t.itemKey)&&typeof t.folderPath==='string'))
    throw new DeviceTransplantError('DEVICE_TRANSPLANT_TARGETS_INVALID','옮길 프로젝트와 폴더를 확인하세요.');
  let record:DeviceTransplantRecord;
  if(input.transplantId){
    record=await deps.store.reopen(input.transplantId,manifest.backupId,now());
  }else{
    const transplantId=input.newTransplantId??randomUUID();
    if(!UUID.test(transplantId))throw new DeviceTransplantError('DEVICE_TRANSPLANT_ID_INVALID','이식 ID를 확인하세요.');
    record=await deps.store.create({transplantId,backupId:manifest.backupId,sourceDeviceId:manifest.sourceDeviceId,sourceSeat:manifest.seat,createdAt:now()});
  }
  const transplantId=record.transplantId,seenItems=new Set<string>(),seenFolders=new Set<string>();
  for(const target of input.targets){
    if(deps.signal?.aborted)break;
    if(seenItems.has(target.itemKey))continue;
    seenItems.add(target.itemKey);
    const previous=record.items.find(i=>i.itemKey===target.itemKey)??null;
    if(previous?.status==='done'){seenFolders.add(previous.folderHash);continue;}
    const item=manifest.items.find(i=>i.itemKey===target.itemKey);
    let receipt:DeviceTransplantReceipt;
    const folderHash=deviceTransplantFolderHash(target.folderPath),stamp=now();
    const blank={itemKey:target.itemKey,name:String(item?.name??'').slice(0,200),repoKey:item?.repoKey??null,folderHash,mode:null,phase:'checking' as const,checks:[],head:null,
      createdBranches:0,restoreBranches:0,wipBranches:0,startedAt:stamp,updatedAt:stamp,verifiedAt:null,targetPortId:previous?.targetPortId??null,truncated:false};
    if(!item)receipt={...blank,status:'skipped',code:'ITEM_NOT_IN_BACKUP'};
    else if(seenFolders.has(folderHash))receipt={...blank,status:'skipped',code:'TARGET_DUPLICATE'};
    else receipt=await transplantItem(deps,{transplantId,manifest,previous},item,target);
    seenFolders.add(folderHash);
    record=await deps.store.record(transplantId,receipt);
    deps.onItem?.(receipt);
  }
  if(deps.signal?.aborted)return record;
  return deps.store.finish(transplantId,overallTransplantStatus(record.items),now());
}

