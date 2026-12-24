import {createHash} from 'node:crypto';
import {existsSync,lstatSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {basename,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {commitEmailProblem} from './commitAuthorCheck';
import {githubRepositoryFromRemote} from './publicRepositoryRemote';
import type {DeviceGitRunner} from './deviceGitRunner';
import {classifyAppGeneratedChange,HOOK_JSON_FILES,parsePorcelainZ,type AppGeneratedOutput,type PorcelainRecord} from './appGeneratedChanges';
import {returnChangeAppWritten,returnPathOrigin,type ReturnChangedPath} from './deviceReturnCheck';

/**
 * 기기 백업 미리보기 (설계 §2.1 ①, 0단계): what a backup of this device would carry, read without changing anything.
 *
 * Read-only by construction: every git call goes through {@link DeviceGitRunner} (no optional locks, no hooks, no
 * fsmonitor, no network). No file content is read except git's own attribute/module files (`.gitattributes`,
 * `.gitmodules`), which decide whether a snapshot would run a filter. Ignored secret files are listed by **name only**
 * — their content is never opened, and nothing here returns an absolute path or a credential-bearing URL.
 */

export interface DeviceBackupProjectInput {portId:string;name:string;folderPath:string;memoryId?:string|null}
/** A registered workspace root. The manifest keeps only rootKey and name; `path` never leaves this device. */
export interface DeviceBackupRootInput {rootKey:string;name:string;path:string}

export type DeviceBackupRemoteKind='github'|'file'|'other'|'none'|'ambiguous';
export interface DeviceBackupRemoteInfo {
  name:string|null;kind:DeviceBackupRemoteKind;
  /** github.com/owner/repo, file:<folder name> or host/path — never userinfo or a token. */
  repoKey:string|null;
  /** Where a reviewed push may go: https://github.com/<slug>.git or a file:// URL. Never sent to an agent. */
  pushUrl:string|null;
  /** The repository config rewrites URLs or sets HTTP auth headers: a push would not go where it says. */
  unsafeConfig:boolean;
}
export interface DeviceBackupBranch {name:string;sha:string;upstream:string|null;ahead:number|null;behind:number|null}
export interface DeviceBackupChanges {staged:number;unstaged:number;untracked:number;conflicted:number}
export interface DeviceBackupWorktree {
  key:string;main:boolean;rootKey:string|null;relPath:string|null;
  branch:string|null;head:string|null;detached:boolean;
  /** null when the status could not be read (missing folder, or a configured filter would run). */
  changes:DeviceBackupChanges|null;dirty:boolean|null;
  /** Absolute path for the snapshot step on this device only. Stripped from every outward view. */
  path:string;
  /**
   * 반납 점검 (2026-12-18): a dirty worktree's changed paths, project-relative, untracked files one by one, each AgentsToZ file
   * with the byte proof that only the app changed it (src/deviceReturnCheck.ts). Absent when the list could not be read.
   * Stripped from the public preview like `path`.
   */
  changedPaths?:ReturnChangedPath[];changedPathsTruncated?:boolean;
}
export type DeviceBackupScanState='ok'|'missing'|'not-git'|'nested'|'duplicate'|'error';
export interface DeviceBackupScanItem {
  itemKey:string;portId:string;name:string;memoryId:string|null;
  rootKey:string|null;relPath:string|null;
  state:DeviceBackupScanState;
  /** For duplicate: the itemKey that already carries this repository. */
  coveredBy?:string;
  busy:boolean;
  head:{kind:'branch'|'detached'|'unborn';branch:string|null;sha:string|null}|null;
  defaultBranch:string|null;
  remote:DeviceBackupRemoteInfo|null;
  branches:DeviceBackupBranch[];branchesTruncated:boolean;
  worktrees:DeviceBackupWorktree[];worktreesTruncated:boolean;
  ignoredSecretNames:string[];ignoredSecretCount:number;ignoredScanComplete:boolean;
  /**
   * 반납 점검 (2026-12-12): linked worktrees on a detached HEAD whose commit is on no remote-tracking ref (`refs/heads` alone
   * misses them), and the repository's stash entries. null when git could not say.
   */
  detachedUnpushed:number|null;stashCount:number|null;
  lfs:boolean;filters:boolean;submodules:string[];
  approxSizeBytes:number|null;
  memory:{tracking:'tracked'|'untracked'|'ignored'|'absent'};
  authorWarning:'empty'|'no-domain'|'local-domain'|null;
  /** Why an uncommitted-work snapshot would be skipped regardless of visibility, or null. */
  wipBlocked:'FILTERS'|'LFS'|null;
  /** Absolute repository paths for this device's run step. Stripped from every outward view. */
  repoRoot:string|null;commonDir:string|null;
}
export interface DeviceBackupPreview {scannedAt:string;items:DeviceBackupScanItem[];truncated:boolean}

export const DEVICE_BACKUP_MAX_PROJECTS=256;
const MAX_BRANCHES=256,MAX_WORKTREES=16,MAX_SECRET_NAMES=64,MAX_SUBMODULES=32,MAX_ATTRIBUTE_FILES=64,ATTRIBUTE_FILE_BYTES=256*1024;
const READ_MS=20_000;

export function deviceBackupItemKey(portId:string):string{return createHash('sha256').update('agentstoz-device-backup-item\0'+portId).digest('hex');}

const SECRET_BASENAMES:RegExp[]=[
  /^\.env(?:\.(?!example$|sample$|template$|dist$)[^/]+)?$/i,
  /\.(?:pem|key|p12|pfx|keystore|jks|ppk|kdbx|secret)$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)$/,
  /^credentials(?:\.json)?$/i,
  /^service[-_]?account[^/]*\.json$/i,
  /^supabase-service\.json$/i,
  /^\.(?:npmrc|netrc|pypirc|htpasswd|git-credentials)$/i,
  /^secrets?(?:\.[^/]+)?$/i,
];
const SECRET_PATHS:RegExp[]=[/(?:^|\/)\.claude\/settings\.local\.json$/i,/(?:^|\/)\.aws\/credentials$/i];
const SECRET_DIRECTORIES=/^(?:secrets?|keys|\.ssh|certs?|private|credentials)$/i;
/** Whether an ignored path looks like a secret by its name. A trailing `/` marks a folder git collapsed. */
export function isSecretLikeName(path:string):boolean{
  const folder=path.endsWith('/'),clean=path.replace(/\/+$/,''),name=clean.split('/').pop()??'';
  if(folder)return SECRET_DIRECTORIES.test(name);
  return SECRET_BASENAMES.some(p=>p.test(name))||SECRET_PATHS.some(p=>p.test(clean));
}

/** Classify a remote URL without credentials. Exported for tests: a token in a URL must never survive. */
export function describeRemoteUrl(raw:string):{kind:'github'|'file'|'other';repoKey:string|null;pushUrl:string|null}{
  const value=raw.trim();
  if(!value||/[\0\r\n]/.test(value))return {kind:'other',repoKey:null,pushUrl:null};
  let stripped=value;
  try{const url=new URL(value);if(url.username||url.password){url.username='';url.password='';stripped=url.toString();}}catch{/* scp-like or a path */}
  const slug=githubRepositoryFromRemote(stripped);
  if(slug)return {kind:'github',repoKey:`github.com/${slug}`,pushUrl:`https://github.com/${slug}.git`};
  let localPath:string|null=null;
  if(/^file:\/\//i.test(stripped)){try{localPath=fileURLToPath(stripped);}catch{localPath=null;}}
  else if(isAbsolute(stripped)&&!/^[A-Za-z0-9.-]+:/.test(stripped))localPath=stripped;
  else if(/^[A-Za-z]:[\\/]/.test(stripped))localPath=stripped;
  if(localPath)return {kind:'file',repoKey:`file:${basename(localPath).replace(/\.git$/,'')||'repository'}`,pushUrl:pathToFileURL(localPath).toString()};
  let repoKey:string|null=null;
  try{const url=new URL(stripped);repoKey=(url.hostname+url.pathname).replace(/\.git$/,'').slice(0,200);}
  catch{const scp=/^[^@\s]+@([^:\s]+):(.+)$/.exec(stripped);repoKey=scp?`${scp[1]}/${scp[2]}`.replace(/\.git$/,'').slice(0,200):null;}
  return {kind:'other',repoKey,pushUrl:null};
}

/** The root that holds `path`, as rootKey and a '/'-separated relative path. Null outside every root. */
export function relativeToRoots(path:string,roots:readonly DeviceBackupRootInput[]):{rootKey:string;relPath:string}|null{
  const target=canonical(path);let best:{rootKey:string;relPath:string;depth:number}|null=null;
  for(const root of roots){
    const base=canonical(root.path),rel=relative(base,target);
    if(rel===''||(!rel.startsWith('..')&&!isAbsolute(rel))){
      const depth=base.split(sep).length;
      if(!best||depth>best.depth)best={rootKey:root.rootKey,relPath:rel.split(sep).join('/'),depth};
    }
  }
  return best?{rootKey:best.rootKey,relPath:best.relPath}:null;
}
function canonical(path:string):string{try{return realpathSync(path);}catch{return resolve(path);}}

interface Ctx {runner:DeviceGitRunner;deadline:number}
async function text(ctx:Ctx,cwd:string,args:string[],maxOutputBytes=1024*1024){
  const timeoutMs=Math.max(1,Math.min(READ_MS,ctx.deadline-Date.now()));
  return ctx.runner.text(args,{cwd,timeoutMs,maxOutputBytes});
}

/** `git status --porcelain=v2 -z` counts. Exported for the snapshot's before/after check. */
export function countPorcelainV2(output:string):DeviceBackupChanges{
  const c:DeviceBackupChanges={staged:0,unstaged:0,untracked:0,conflicted:0};
  const fields=output.split('\0');
  for(let i=0;i<fields.length;i++){
    const f=fields[i]!;
    if(f.startsWith('1 ')||f.startsWith('2 ')){const xy=f.slice(2,4);if(xy[0]!=='.')c.staged++;if(xy[1]!=='.')c.unstaged++;if(f.startsWith('2 '))i++;}
    else if(f.startsWith('u '))c.conflicted++;
    else if(f.startsWith('? '))c.untracked++;
  }
  return c;
}

function parseWorktrees(output:string):{path:string;head:string|null;branch:string|null;detached:boolean;bare:boolean}[]{
  const out:{path:string;head:string|null;branch:string|null;detached:boolean;bare:boolean}[]=[];
  let cur:{path:string;head:string|null;branch:string|null;detached:boolean;bare:boolean}|null=null;
  for(const field of output.split('\0')){
    if(!field){if(cur)out.push(cur);cur=null;continue;}
    if(field.startsWith('worktree ')){if(cur)out.push(cur);cur={path:field.slice(9),head:null,branch:null,detached:false,bare:false};continue;}
    if(!cur)continue;
    if(field.startsWith('HEAD '))cur.head=/^[0-9a-f]{40,64}$/.test(field.slice(5))&&!/^0+$/.test(field.slice(5))?field.slice(5):null;
    else if(field.startsWith('branch refs/heads/'))cur.branch=field.slice(18);
    else if(field==='detached')cur.detached=true;
    else if(field==='bare')cur.bare=true;
  }
  if(cur)out.push(cur);
  return out;
}

async function filterState(ctx:Ctx,top:string,commonDir:string):Promise<{filters:boolean;lfs:boolean}>{
  const config=await text(ctx,top,['config','--local','--name-only','--get-regexp','^filter\\.']);
  let filters=config.code===0&&config.stdout.trim().length>0,lfs=/^filter\.lfs\./m.test(config.stdout);
  if(config.code!==0&&config.code!==1)filters=true;// unknown → assume a filter could run
  const listed=await text(ctx,top,['ls-files','-z','--',':(glob)**/.gitattributes'],4*1024*1024);
  const files=listed.code===0?listed.stdout.split('\0').filter(Boolean).slice(0,MAX_ATTRIBUTE_FILES):[];
  if(listed.code!==0)filters=true;
  const info=await text(ctx,top,['rev-parse','--git-path','info/attributes']);
  const candidates=files.map(f=>resolve(top,f));
  if(info.code===0&&info.stdout.trim())candidates.push(resolve(top,info.stdout.trim()));
  for(const file of candidates){
    try{
      const st=statSync(file);if(!st.isFile())continue;
      if(st.size>ATTRIBUTE_FILE_BYTES){filters=true;continue;}
      const content=readFileSync(file,'utf8');
      if(/(?:^|\s)filter=/m.test(content))filters=true;
      if(/(?:^|\s)filter=lfs\b/m.test(content))lfs=true;
    }catch{/* missing in this checkout */}
  }
  if(existsSync(resolve(commonDir,'lfs')))lfs=true;
  return {filters:filters||lfs,lfs};
}

async function readRemote(ctx:Ctx,top:string):Promise<DeviceBackupRemoteInfo>{
  const listed=await text(ctx,top,['remote']);
  const names=listed.code===0?listed.stdout.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).slice(0,32):[];
  // `--includes`: with --local git skips include.path by default, and a rewrite in an included file still applies to the push.
  // An include directive itself is refused too: the file it names can change after this check.
  const unsafe=await text(ctx,top,['config','--local','--includes','--name-only','--get-regexp','^(url\\..*\\.(insteadof|pushinsteadof)|http\\..*(extraheader|cookiefile|proxy)|credential\\..*|include\\..*|includeif\\..*)$']);
  const unsafeConfig=unsafe.code===0&&unsafe.stdout.trim().length>0||(unsafe.code!==0&&unsafe.code!==1);
  if(!names.length)return {name:null,kind:'none',repoKey:null,pushUrl:null,unsafeConfig};
  const name=names.includes('origin')?'origin':names.length===1?names[0]!:null;
  if(!name)return {name:null,kind:'ambiguous',repoKey:null,pushUrl:null,unsafeConfig};
  const urls=await text(ctx,top,['remote','get-url','--push','--all',name]);
  const list=urls.code===0?urls.stdout.split(/\r?\n/).map(s=>s.trim()).filter(Boolean):[];
  if(list.length!==1)return {name,kind:'ambiguous',repoKey:null,pushUrl:null,unsafeConfig};
  return {name,...describeRemoteUrl(list[0]!),unsafeConfig};
}

async function readBranches(ctx:Ctx,top:string):Promise<{branches:DeviceBackupBranch[];truncated:boolean}>{
  const r=await text(ctx,top,['for-each-ref','--format=%(refname)%00%(objectname)%00%(upstream:short)%00%(upstream:track,nobracket)','refs/heads/'],4*1024*1024);
  if(r.code!==0)return {branches:[],truncated:false};
  const rows=r.stdout.split('\n').filter(Boolean);
  const branches:DeviceBackupBranch[]=[];
  for(const row of rows.slice(0,MAX_BRANCHES)){
    const [ref,sha,upstream,track]=row.split('\0');
    if(!ref?.startsWith('refs/heads/')||!/^[0-9a-f]{40,64}$/.test(sha??''))continue;
    const ahead=/ahead (\d+)/.exec(track??''),behind=/behind (\d+)/.exec(track??'');
    const gone=(track??'').includes('gone');
    branches.push({name:ref.slice(11),sha:sha!,upstream:upstream||null,
      ahead:upstream&&!gone?Number(ahead?.[1]??0):null,behind:upstream&&!gone?Number(behind?.[1]??0):null});
  }
  return {branches,truncated:rows.length>MAX_BRANCHES};
}

async function readWorktreeChanges(ctx:Ctx,path:string,filters:boolean):Promise<DeviceBackupChanges|null>{
  // A configured content filter may run during status; a preview never runs repository programs.
  if(filters||!existsSync(path))return null;
  const r=await text(ctx,path,['status','--porcelain=v2','-z','--untracked-files=normal','--ignore-submodules=dirty'],8*1024*1024);
  return r.code===0?countPorcelainV2(r.stdout):null;
}

const CHANGED_PATHS_MAX=2000,APP_PROOF_BYTES=1_000_000;
/** A regular file (not a symlink) of at most `limit` bytes, or null. */
function regularFile(path:string,limit:number):Buffer|null{
  try{const s=lstatSync(path);return s.isFile()&&s.size<=limit?readFileSync(path):null;}catch{return null;}
}
const utf8=(bytes:Buffer|null)=>{if(!bytes)return null;try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{return null;}};
/**
 * 반납 점검's list of a dirty worktree's changed paths (2026-12-18). Only the AgentsToZ files among them (`returnPathOrigin`
 * 'needs-proof') are read, bounded, to prove whether the app alone changed them; no content leaves this function, only the
 * verdict. A list cut at its limit says so; a failed read gives none (the screen then keeps its count rule).
 */
async function readChangedPaths(ctx:Ctx,path:string,expected:()=>AppGeneratedOutput|null):Promise<Pick<DeviceBackupWorktree,'changedPaths'|'changedPathsTruncated'>>{
  const r=await text(ctx,path,['status','--porcelain=v1','-z','--untracked-files=all','--ignore-submodules=dirty'],8*1024*1024);
  if(r.code!==0||r.overflow||r.timedOut)return {};
  const records=parsePorcelainZ(r.stdout);
  let testerMeta:string|null|undefined;
  const changedPaths:ReturnChangedPath[]=[];
  for(const record of records.slice(0,CHANGED_PATHS_MAX)){
    const entry:ReturnChangedPath={path:record.path,xy:record.xy};
    if(returnPathOrigin(record.path,record.xy)==='needs-proof'){
      if(testerMeta===undefined)testerMeta=utf8(regularFile(join(path,'.agentstoz/tester-agent.json'),APP_PROOF_BYTES));
      entry.appWritten=await appWrittenChange(ctx,path,record,testerMeta,expected);
    }
    changedPaths.push(entry);
  }
  return records.length>CHANGED_PATHS_MAX?{changedPaths,changedPathsTruncated:true}:{changedPaths};
}
/** Whether only AgentsToZ changed this app file: src/deviceReturnCheck.ts first, then 팀 작전's src/appGeneratedChanges.ts. */
async function appWrittenChange(ctx:Ctx,cwd:string,record:PorcelainRecord,testerMeta:string|null,expected:()=>AppGeneratedOutput|null):Promise<boolean>{
  try{
    const working=regularFile(join(cwd,record.path),APP_PROOF_BYTES);
    let head:Buffer|null=null;
    if(record.xy===' M'){
      const timeoutMs=Math.max(1,Math.min(READ_MS,ctx.deadline-Date.now()));
      const blob=await ctx.runner.run(['cat-file','blob',`HEAD:${record.path}`],{cwd,timeoutMs,maxOutputBytes:APP_PROOF_BYTES+1});
      head=blob.code===0&&!blob.overflow&&!blob.timedOut?blob.stdout:null;
    }
    const decided=returnChangeAppWritten(record.path,record.xy,{working:utf8(working),
      workingSha256:working?createHash('sha256').update(working).digest('hex'):null,head:utf8(head),testerMeta});
    if(decided!==null)return decided;
    // A new hook file is the app's when, read as a change from `{}`, only this build's own rows are in it.
    const newHook=record.xy==='??'&&Object.hasOwn(HOOK_JSON_FILES,record.path);
    return classifyAppGeneratedChange({projectPath:record.path,xy:newHook?' M':record.xy,head:newHook?Buffer.from('{}'):head,working,expected:expected()})?.owned===true;
  }catch{return false;}
}

async function readIgnoredSecretNames(ctx:Ctx,top:string):Promise<{names:string[];count:number;complete:boolean}>{
  const r=await text(ctx,top,['ls-files','-z','--others','--ignored','--exclude-standard','--directory','--no-empty-directory'],8*1024*1024);
  if(r.code!==0)return {names:[],count:0,complete:false};
  const hits=r.stdout.split('\0').filter(Boolean).filter(isSecretLikeName);
  return {names:hits.slice(0,MAX_SECRET_NAMES),count:hits.length,complete:true};
}

/** Worktrees whose detached HEAD has commits on no remote-tracking ref; null when any count failed. */
async function readDetachedUnpushed(ctx:Ctx,top:string,worktrees:readonly {detached:boolean;head:string|null}[]):Promise<number|null>{
  let count=0;
  for(const w of worktrees){
    if(!w.detached||!w.head)continue;
    const r=await text(ctx,top,['rev-list','--count',w.head,'--not','--remotes']);
    const n=r.code===0?Number(r.stdout.trim()):Number.NaN;
    if(!Number.isSafeInteger(n))return null;
    if(n>0)count++;
  }
  return count;
}
/** How many stash entries the repository holds (they live in refs/stash's reflog, never on a remote). */
async function readStashCount(ctx:Ctx,top:string):Promise<number|null>{
  const has=await text(ctx,top,['rev-parse','-q','--verify','refs/stash']);
  if(has.code===1)return 0;
  if(has.code!==0)return null;
  const r=await text(ctx,top,['rev-list','--walk-reflogs','--count','refs/stash']);
  const n=r.code===0?Number(r.stdout.trim()):Number.NaN;
  return Number.isSafeInteger(n)?n:null;
}

async function readMemoryTracking(ctx:Ctx,top:string,folder:string):Promise<DeviceBackupScanItem['memory']['tracking']>{
  const config=resolve(folder,'.agent-memory','config.json');
  if(!existsSync(config))return 'absent';
  const rel=relative(top,config).split(sep).join('/');
  if((await text(ctx,top,['ls-files','--error-unmatch','--',`:(literal)${rel}`])).code===0)return 'tracked';
  return (await text(ctx,top,['check-ignore','-q','--',rel])).code===0?'ignored':'untracked';
}

async function readSubmodules(ctx:Ctx,top:string):Promise<string[]>{
  if(!existsSync(resolve(top,'.gitmodules')))return [];
  const r=await text(ctx,top,['config','--file','.gitmodules','--get-regexp','^submodule\\..*\\.path$']);
  if(r.code!==0)return [];
  return r.stdout.split(/\r?\n/).map(line=>line.slice(line.indexOf(' ')+1).trim()).filter(Boolean).slice(0,MAX_SUBMODULES);
}

async function approxSize(ctx:Ctx,top:string):Promise<number|null>{
  const r=await text(ctx,top,['count-objects','-v']);
  if(r.code!==0)return null;
  const kib=(key:string)=>Number(new RegExp(`^${key}: (\\d+)$`,'m').exec(r.stdout)?.[1]??0);
  return (kib('size')+kib('size-pack'))*1024;
}

function emptyItem(project:DeviceBackupProjectInput,roots:readonly DeviceBackupRootInput[],state:DeviceBackupScanState):DeviceBackupScanItem{
  const place=existsSync(project.folderPath)?relativeToRoots(project.folderPath,roots):null;
  return {itemKey:deviceBackupItemKey(project.portId),portId:project.portId,name:project.name,memoryId:project.memoryId??null,
    rootKey:place?.rootKey??null,relPath:place?.relPath??null,state,busy:false,head:null,defaultBranch:null,remote:null,
    branches:[],branchesTruncated:false,worktrees:[],worktreesTruncated:false,ignoredSecretNames:[],ignoredSecretCount:0,ignoredScanComplete:false,
    detachedUnpushed:null,stashCount:null,lfs:false,filters:false,submodules:[],approxSizeBytes:null,memory:{tracking:'absent'},authorWarning:null,wipBlocked:null,repoRoot:null,commonDir:null};
}

/** One registered project. Never throws for a broken folder; the state says what was found. */
export async function scanDeviceBackupProject(runner:DeviceGitRunner,project:DeviceBackupProjectInput,options:{roots:readonly DeviceBackupRootInput[];isBusy?:(folder:string)=>boolean;deadlineMs?:number;
  /** What this build writes into a project (src/appGeneratedChanges.ts), for 반납 점검's proofs; absent → those files are not proven. */
  appGenerated?:(folder:string)=>AppGeneratedOutput|null}):Promise<DeviceBackupScanItem>{
  const ctx:Ctx={runner,deadline:Date.now()+(options.deadlineMs??60_000)};
  if(!project.folderPath||!isAbsolute(project.folderPath)||!existsSync(project.folderPath))return emptyItem(project,options.roots,'missing');
  try{
    const folder=canonical(project.folderPath);
    const top=await text(ctx,folder,['rev-parse','--show-toplevel']);
    if(top.code!==0||!top.stdout.trim())return emptyItem(project,options.roots,'not-git');
    const repoTop=canonical(top.stdout.trim());
    if(repoTop!==folder)return {...emptyItem(project,options.roots,'nested'),repoRoot:repoTop};
    const common=await text(ctx,folder,['rev-parse','--path-format=absolute','--git-common-dir']);
    const commonDir=common.code===0&&common.stdout.trim()?canonical(common.stdout.trim()):null;
    if(!commonDir)return emptyItem(project,options.roots,'error');
    const item=emptyItem(project,options.roots,'ok');
    item.repoRoot=folder;item.commonDir=commonDir;item.busy=options.isBusy?.(folder)??false;
    const {filters,lfs}=await filterState(ctx,folder,commonDir);
    item.filters=filters;item.lfs=lfs;item.wipBlocked=lfs?'LFS':filters?'FILTERS':null;
    const head=await text(ctx,folder,['rev-parse','--verify','-q','HEAD^{commit}']);
    const symbolic=await text(ctx,folder,['symbolic-ref','-q','HEAD']);
    const headSha=head.code===0&&/^[0-9a-f]{40,64}$/.test(head.stdout.trim())?head.stdout.trim():null;
    const branchRef=symbolic.code===0?symbolic.stdout.trim():'';
    item.head={kind:!headSha?'unborn':branchRef.startsWith('refs/heads/')?'branch':'detached',branch:branchRef.startsWith('refs/heads/')?branchRef.slice(11):null,sha:headSha};
    item.remote=await readRemote(ctx,folder);
    if(item.remote.name){
      const d=await text(ctx,folder,['symbolic-ref','-q','--short',`refs/remotes/${item.remote.name}/HEAD`]);
      item.defaultBranch=d.code===0?d.stdout.trim().replace(new RegExp(`^${item.remote.name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}/`),'')||null:null;
    }
    const b=await readBranches(ctx,folder);item.branches=b.branches;item.branchesTruncated=b.truncated;
    const wt=await text(ctx,folder,['worktree','list','--porcelain','-z']);
    const listed=wt.code===0?parseWorktrees(wt.stdout).filter(w=>!w.bare):[];
    item.worktreesTruncated=listed.length>MAX_WORKTREES;
    let expected:AppGeneratedOutput|null|undefined;
    const expectedOutput=()=>{if(expected===undefined){try{expected=options.appGenerated?.(folder)??null;}catch{expected=null;}}return expected;};
    for(const [index,w] of listed.slice(0,MAX_WORKTREES).entries()){
      const path=canonical(w.path),main=index===0;
      const place=relativeToRoots(path,options.roots),changes=await readWorktreeChanges(ctx,path,filters);
      const dirty=changes?changes.staged+changes.unstaged+changes.untracked+changes.conflicted>0:null;
      item.worktrees.push({key:main?'main':'wt-'+createHash('sha256').update(path).digest('hex').slice(0,8),main,rootKey:place?.rootKey??null,relPath:place?.relPath??null,
        branch:w.branch,head:w.head,detached:w.detached,changes,dirty,path,...(dirty?await readChangedPaths(ctx,path,expectedOutput):{})});
    }
    item.detachedUnpushed=await readDetachedUnpushed(ctx,folder,item.worktrees);
    item.stashCount=await readStashCount(ctx,folder);
    const secrets=await readIgnoredSecretNames(ctx,folder);
    item.ignoredSecretNames=secrets.names;item.ignoredSecretCount=secrets.count;item.ignoredScanComplete=secrets.complete;
    item.submodules=await readSubmodules(ctx,folder);
    item.approxSizeBytes=await approxSize(ctx,folder);
    item.memory={tracking:await readMemoryTracking(ctx,folder,folder)};
    item.authorWarning=commitEmailProblem((await runner.personalIdentity(folder)).email)?.reason??null;
    return item;
  }catch{return emptyItem(project,options.roots,'error');}
}

/** Every registered project, a few at a time. Projects sharing one repository are scanned once. */
export async function scanDeviceBackupPreview(runner:DeviceGitRunner,projects:readonly DeviceBackupProjectInput[],options:{roots:readonly DeviceBackupRootInput[];isBusy?:(folder:string)=>boolean;concurrency?:number;now?:()=>Date;
  appGenerated?:(folder:string)=>AppGeneratedOutput|null}):Promise<DeviceBackupPreview>{
  const list=projects.slice(0,DEVICE_BACKUP_MAX_PROJECTS),items:DeviceBackupScanItem[]=new Array(list.length);
  let next=0;
  const worker=async()=>{while(next<list.length){const i=next++;items[i]=await scanDeviceBackupProject(runner,list[i]!,options);}};
  await Promise.all(Array.from({length:Math.max(1,Math.min(options.concurrency??4,8))},worker));
  // One repository, one item: a registered linked worktree is carried by the item that owns the repository.
  const owner=new Map<string,DeviceBackupScanItem>();
  const ordered=[...items].sort((a,b)=>Number(isMainCheckout(b))-Number(isMainCheckout(a)));
  for(const item of ordered){
    if(item.state!=='ok'||!item.commonDir)continue;
    const first=owner.get(item.commonDir);
    if(first){item.state='duplicate';item.coveredBy=first.itemKey;}else owner.set(item.commonDir,item);
  }
  return {scannedAt:(options.now?.()??new Date()).toISOString(),items,truncated:projects.length>list.length};
}
function isMainCheckout(item:DeviceBackupScanItem):boolean{return item.state==='ok'&&item.worktrees[0]?.path===item.repoRoot;}

/** The outward view (screen and agent): no absolute paths, no push URL. */
export function deviceBackupPublicItem(item:DeviceBackupScanItem){
  const {repoRoot:_r,commonDir:_c,remote,worktrees,...rest}=item;
  return {...rest,remote:remote?{name:remote.name,kind:remote.kind,repoKey:remote.repoKey,unsafeConfig:remote.unsafeConfig}:null,
    worktrees:worktrees.map(({path:_p,changedPaths:_c,changedPathsTruncated:_t,...w})=>w)};
}
export function deviceBackupPublicPreview(preview:DeviceBackupPreview){
  return {scannedAt:preview.scannedAt,truncated:preview.truncated,items:preview.items.map(deviceBackupPublicItem)};
}

/**
 * What the read-only MCP tool returns: a short summary per project and ignored secret file names only. No paths,
 * URLs, repository names, SHAs or commit text — the AI reads what a backup would carry, not the repository.
 */
export function deviceBackupAgentSummary(preview:DeviceBackupPreview){
  const items=preview.items.map(item=>({
    projectId:item.portId,name:item.name,state:item.state,busy:item.busy,
    remote:item.remote?.kind??null,
    head:item.head?.kind??null,
    branches:item.branches.length,branchesAhead:item.branches.filter(b=>(b.ahead??0)>0).length,
    branchesWithoutUpstream:item.branches.filter(b=>!b.upstream).length,
    worktrees:item.worktrees.length,dirtyWorktrees:item.worktrees.filter(w=>w.dirty).length,
    changes:item.worktrees.reduce((sum,w)=>sum+(w.changes?w.changes.staged+w.changes.unstaged+w.changes.untracked+w.changes.conflicted:0),0),
    ignoredSecretNames:item.ignoredSecretNames,ignoredSecretCount:item.ignoredSecretCount,
    lfs:item.lfs,filters:item.filters,submodules:item.submodules.length,memory:item.memory.tracking,
    approxSizeMB:item.approxSizeBytes===null?null:Math.round(item.approxSizeBytes/1048576),
  }));
  return {scannedAt:preview.scannedAt,projectCount:items.length,truncated:preview.truncated,
    note:'읽기 전용 미리보기입니다. 백업 실행은 AgentsToZ 앱 화면(도구 및 설정 → 기기 백업·이식)에서만 합니다. 비밀 파일은 이름만 보이고 내용은 읽지 않았습니다. GitHub 원격은 숨은 백업 실측 전이라 지금은 건너뛰고 로컬 저장소 원격만 올립니다.',items};
}
