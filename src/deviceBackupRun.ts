import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,rmSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import type {DeviceGitRunner} from './deviceGitRunner';
import {DeviceBackupManifestStore,type DeviceBackupManifest,type DeviceBackupManifestItem,type DeviceBackupStatus} from './deviceBackupManifest';
import {deviceBackupRefPrefix,pushBackupRefs,scanOutgoingObjects,type DeviceBackupRemote} from './deviceBackupPush';
import {describeRemoteUrl,deviceBackupItemKey,scanDeviceBackupProject,type DeviceBackupPreview,type DeviceBackupProjectInput,type DeviceBackupRootInput,type DeviceBackupScanItem} from './deviceBackupScan';
import {snapshotWorktree,WIP_FALLBACK_IDENTITY,type SnapshotInput,type WipIdentity} from './deviceBackupSnapshot';
import {DEVICE_BACKUP_GITHUB_REFS_MEASURED} from './deviceBackupGate';

/**
 * 기기 백업 실행 (설계 §2.1 ②–⑤, 1a단계). One project at a time, each inside its workspace lease:
 * re-scan → snapshot uncommitted work → scan what would leave → push hidden refs → record the item.
 *
 * A busy lease skips that project (the backup becomes partial); the lease is never reclaimed. A resumed backup keeps
 * its ref prefix and skips items already pushed; an `unknown` item is not sent again unless the person asked for that
 * item by key. Asking for unknown items re-runs only those (and projects not attempted yet), never a failed or skipped
 * one. Each item is recorded as `unknown` right before git starts sending, so a push cut off by an app quit stays
 * unknown on resume. The person's work tree, index, HEAD and refs are compared before and after; any difference fails
 * that project. Projects the plan skipped are recorded too, so a backup that left one behind is never `complete`.
 *
 * On a public repository (or one whose visibility is unknown) a hidden ref is readable by anyone, so only branches
 * whose commits the remote already has are sent; the rest are counted in `publicWithheld` and named in the checklist.
 *
 * `signal` (app shutdown) kills the git in progress, starts no further project and leaves the manifest `running`
 * (interrupted, resumable); a project cut off before its push began gets no row, so a resume runs it from the start.
 */
export const DEVICE_BACKUP_PLAN_TTL_MS=10*60_000;

/**
 * Design §8 step 0 (src/deviceBackupGate.ts): until the GitHub hidden-ref measurement is recorded, a GitHub remote is
 * skipped at plan time and again at run time (`GITHUB_REFS_UNMEASURED`). The constant lives in that browser-safe module so
 * the screen's 「이식」 tab and 「내보내기」 follow the same switch; it is re-exported here for the backup's callers.
 */
export {DEVICE_BACKUP_GITHUB_REFS_MEASURED};
const githubRefsUnmeasured=(kind:string|undefined)=>kind==='github'&&!DEVICE_BACKUP_GITHUB_REFS_MEASURED;

export interface DeviceBackupPlanItem {itemKey:string;portId:string;name:string;action:'backup'|'skip';reason:string|null;wip:boolean}
export interface DeviceBackupPlan {seat:string;items:DeviceBackupPlanItem[];planHash:string}

const STATE_SKIP:Record<string,string>={missing:'FOLDER_MISSING','not-git':'NOT_GIT',nested:'NESTED_FOLDER',duplicate:'DUPLICATE',error:'SCAN_FAILED'};
/** Skips that leave nothing behind: another item carries the repository, or there is nothing to carry. */
const BENIGN_SKIPS=new Set(['DUPLICATE','NOTHING_TO_BACK_UP']);

/** What a backup would do per project, and the hash the person confirms. Exclusions and WIP-off are the person's. */
export function buildDeviceBackupPlan(preview:DeviceBackupPreview,seat:string,choices:{exclude?:readonly string[];wipOff?:readonly string[];cloud?:boolean}={}):DeviceBackupPlan{
  const exclude=new Set(choices.exclude??[]),wipOff=new Set(choices.wipOff??[]);
  const items=preview.items.map((item):DeviceBackupPlanItem=>{
    const base={itemKey:item.itemKey,portId:item.portId,name:item.name};
    if(exclude.has(item.itemKey))return {...base,action:'skip',reason:'EXCLUDED',wip:false};
    if(item.state!=='ok')return {...base,action:'skip',reason:STATE_SKIP[item.state]??'SCAN_FAILED',wip:false};
    if(choices.cloud)return {...base,action:'backup',reason:null,wip:!wipOff.has(item.itemKey)};
    if(!item.remote||item.remote.kind==='none')return {...base,action:'skip',reason:'NO_REMOTE',wip:false};
    if(item.remote.kind==='ambiguous')return {...base,action:'skip',reason:'REMOTE_AMBIGUOUS',wip:false};
    if(item.remote.kind==='other')return {...base,action:'skip',reason:'REMOTE_UNSUPPORTED',wip:false};
    if(item.remote.unsafeConfig)return {...base,action:'skip',reason:'REMOTE_UNSAFE_CONFIG',wip:false};
    if(githubRefsUnmeasured(item.remote.kind))return {...base,action:'skip',reason:'GITHUB_REFS_UNMEASURED',wip:false};
    return {...base,action:'backup',reason:null,wip:!wipOff.has(item.itemKey)&&!item.wipBlocked};
  }).sort((a,b)=>a.itemKey.localeCompare(b.itemKey));
  const planHash=createHash('sha256').update(JSON.stringify({seat,items:items.map(i=>[i.itemKey,i.action,i.reason,i.wip])})).digest('hex');
  return {seat,items,planHash};
}

export interface DeviceBackupRunDeps {
  runner:DeviceGitRunner;
  store:DeviceBackupManifestStore;
  /** `<app-data>/device-backup/tmp`: one subfolder per backup, removed afterwards. */
  scratchRoot:string;
  roots:readonly DeviceBackupRootInput[];
  /** The project's workspace lease. Throws an error with code WORKSPACE_LEASE_BUSY when another task holds it. */
  withLease<T>(folder:string,work:()=>Promise<T>):Promise<T>;
  resolveRemote(item:DeviceBackupScanItem):Promise<DeviceBackupRemote|{skip:string}>;
  /** The encrypted cloud destination captures the same snapshot independently of the project's own remote. */
  captureCloud?(input:{scan:DeviceBackupScanItem;item:DeviceBackupManifestItem;refs:ReadonlyMap<string,string>}):Promise<DeviceBackupManifestItem['result']>;
  snapshotLimits?:SnapshotInput['limits'];
  identity?(cwd:string):Promise<WipIdentity>;
  now?:()=>Date;
  seat:string;profileId:string|null;deviceId:string|null;platform:string;appBuild:number|null;
  /** Progress for a screen; never awaited for correctness. */
  onItem?(item:DeviceBackupManifestItem):void;
  /** App shutdown. `runner` should be the same signal's {@link DeviceGitRunner.withSignal} so a running git is killed too. */
  signal?:AbortSignal;
}
export interface DeviceBackupRunInput {
  /** Resume this backup (same ref prefix). Omitted → a new backup. */
  backupId?:string;
  /** The ID a new backup gets, so a screen can follow it before the first project finishes. Default: a random UUID. */
  newBackupId?:string;
  planHash:string;
  projects:readonly {project:DeviceBackupProjectInput;wip:boolean}[];
  /** Items whose push outcome was unknown and that the person chose to send again with the same refs and SHAs. */
  retryUnknownItemKeys?:readonly string[];
  /** Projects the plan skips, with the plan's reason: recorded as skipped, never run. */
  skipped?:readonly {project:DeviceBackupProjectInput;reason:string}[];
}

const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');

/**
 * What a snapshot must leave exactly as it was, for one worktree. `status` is left out when a content filter is
 * configured: status could run the repository's clean filter, and such a repository gets no snapshot anyway.
 */
async function worktreeFingerprint(runner:DeviceGitRunner,cwd:string,withStatus:boolean):Promise<string>{
  const read=async(args:string[])=>{const r=await runner.text(args,{cwd,timeoutMs:60_000,maxOutputBytes:16*1024*1024});return `${r.code}:${r.stdout}`;};
  const indexPath=(await runner.text(['rev-parse','--git-path','index'],{cwd,timeoutMs:10_000})).stdout.trim();
  const headPath=(await runner.text(['rev-parse','--git-path','HEAD'],{cwd,timeoutMs:10_000})).stdout.trim();
  const file=(p:string)=>{if(!p)return 'none';try{return hash(readFileSync(isAbsolute(p)?p:resolve(cwd,p)));}catch{return 'absent';}};
  return hash([file(indexPath),file(headPath),await read(['symbolic-ref','-q','HEAD']),await read(['for-each-ref','--format=%(refname) %(objectname)','refs/heads/','refs/tags/','refs/stash']),
    withStatus?await read(['status','--porcelain=v2','-z','--untracked-files=normal','--ignore-submodules=dirty']):'no-status'].join('\n'));
}

class DeviceBackupAbortedError extends Error {readonly code='DEVICE_BACKUP_ABORTED';constructor(){super('앱이 꺼지는 중이라 백업을 멈췄습니다.');this.name='DeviceBackupAbortedError';}}

/**
 * Branch tips whose commits are not all on `remoteName`'s remote-tracking refs: pushing them to a public repository
 * would publish work that is not public yet. The tracking refs count only when that remote fetches from the very
 * repository the backup pushes to (`targetRepoKey`). Anything that cannot be read or matched counts as unpublished.
 */
async function unpublishedTips(runner:DeviceGitRunner,cwd:string,remoteName:string|null,targetRepoKey:string,tips:readonly string[]):Promise<Set<string>>{
  const unique=[...new Set(tips)];
  if(!unique.length)return new Set();
  if(!remoteName||!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remoteName))return new Set(unique);
  const fetched=await runner.text(['remote','get-url','--all',remoteName],{cwd,timeoutMs:10_000});
  const urls=fetched.code===0?fetched.stdout.split(/\r?\n/).map(line=>line.trim()).filter(Boolean):[];
  if(urls.length!==1||describeRemoteUrl(urls[0]!).repoKey?.toLowerCase()!==targetRepoKey.toLowerCase())return new Set(unique);
  const r=await runner.text(['rev-list',...unique,'--not',`--remotes=${remoteName}`],{cwd,timeoutMs:5*60_000,maxOutputBytes:32*1024*1024});
  if(r.code!==0||r.overflow)return new Set(unique);
  const listed=new Set(r.stdout.split('\n').map(line=>line.trim()).filter(Boolean));
  return new Set(unique.filter(tip=>listed.has(tip)));
}

function itemShell(scan:DeviceBackupScanItem):DeviceBackupManifestItem{
  return {itemKey:scan.itemKey,name:scan.name,memoryId:scan.memoryId,rootKey:scan.rootKey,relPath:scan.relPath,
    repoKey:scan.remote?.repoKey??null,visibility:null,repositoryId:null,defaultBranch:scan.defaultBranch,currentBranch:scan.head?.branch??null,
    branches:[],worktrees:[],wip:{included:false,skipped:null},ignoredSecretNames:scan.ignoredSecretNames,lfs:scan.lfs,submodules:scan.submodules,filters:scan.filters,
    memory:scan.memory,identity:null,authorWarning:scan.authorWarning,blockedFiles:[],result:{status:'skipped',code:null,verifiedAt:null},truncated:scan.branchesTruncated||scan.worktreesTruncated};
}
const skipped=(item:DeviceBackupManifestItem,code:string):DeviceBackupManifestItem=>({...item,result:{status:'skipped',code,verifiedAt:null}});

async function backupOne(deps:DeviceBackupRunDeps,manifest:DeviceBackupManifest,entry:{project:DeviceBackupProjectInput;wip:boolean},seen:Set<string>,expected?:ReadonlyMap<string,string>):Promise<DeviceBackupManifestItem>{
  // Shutdown: a git call it cut short reads as a failure, so stop before any such result is judged or recorded.
  const stopped=()=>{if(deps.signal?.aborted)throw new DeviceBackupAbortedError();};
  stopped();
  const scan=await scanDeviceBackupProject(deps.runner,entry.project,{roots:deps.roots});
  stopped();
  const shell=itemShell(scan);
  if(scan.state!=='ok'||!scan.repoRoot||!scan.commonDir)return skipped(shell,STATE_SKIP[scan.state]??'SCAN_FAILED');
  if(seen.has(scan.commonDir))return skipped(shell,'DUPLICATE');
  seen.add(scan.commonDir);
  // The remote is checked again now, not only at plan time: a URL rewrite or credential header added since then stops it.
  const remoteSkip=!scan.remote||scan.remote.kind==='none'?'NO_REMOTE':scan.remote.kind==='ambiguous'?'REMOTE_AMBIGUOUS'
    :scan.remote.kind==='other'?'REMOTE_UNSUPPORTED':scan.remote.unsafeConfig?'REMOTE_UNSAFE_CONFIG'
    :githubRefsUnmeasured(scan.remote.kind)?'GITHUB_REFS_UNMEASURED':null;
  if(remoteSkip&&!deps.captureCloud)return skipped(shell,remoteSkip);
  const remote=deps.captureCloud?null:await deps.resolveRemote(scan);
  if(remote&&'skip' in remote)return skipped(shell,remote.skip);
  const prefix=manifest.refPrefix,refs=new Map<string,string>();
  const item:DeviceBackupManifestItem={...shell,
    repoKey:remote?.repoKey??(scan.remote?.kind==='github'&&!scan.remote.unsafeConfig?scan.remote.repoKey:null),
    visibility:remote?.visibility??'PRIVATE',repositoryId:remote?.repositoryId??null};
  // Anyone can read hidden refs on a public repository: send only what the remote already has (FB-5).
  const exposed=remote!==null&&remote.visibility!=='PRIVATE'&&remote.visibility!=='LOCAL';
  const tips=[...scan.branches.map(b=>b.sha),...scan.worktrees.flatMap(w=>w.detached&&w.head?[w.head]:[])];
  const unpublished=exposed?await unpublishedTips(deps.runner,scan.repoRoot,scan.remote?.name??null,remote.repoKey,tips):new Set<string>();
  stopped();
  let withheld=0;
  for(const b of scan.branches){
    if(unpublished.has(b.sha)){withheld++;continue;}
    const ref=`${prefix}/heads/${b.name}`;refs.set(ref,b.sha);item.branches.push({name:b.name,sha:b.sha,upstream:b.upstream,ahead:b.ahead,ref});
  }
  // Public repositories never receive uncommitted work (owner decision 2): hidden refs are readable by anyone there.
  const wipReason=!entry.wip?'WIP_NOT_SELECTED':scan.wipBlocked?`WIP_${scan.wipBlocked}`:remote?.visibility==='PUBLIC'?'PUBLIC_REPOSITORY'
    :remote?.visibility===null?'VISIBILITY_UNKNOWN':null;
  const identity=wipReason?null:await (deps.identity?.(scan.repoRoot)??Promise.resolve(WIP_FALLBACK_IDENTITY));
  const before=new Map<string,string>(),withStatus=!scan.filters;
  for(const wt of scan.worktrees)before.set(wt.key,await worktreeFingerprint(deps.runner,wt.path,withStatus));
  stopped();
  let anyWip=false;
  for(const wt of scan.worktrees){
    const row:DeviceBackupManifestItem['worktrees'][number]={key:wt.key,relPath:wt.relPath,branch:wt.branch,head:wt.head,detachedRef:null,wipRef:null,wip:null,index:null,wipSkipped:null};
    if(deps.captureCloud&&wt.head)refs.set(`${prefix}/detached/${wt.key}`,wt.head);
    if(wt.detached&&wt.head){
      if(unpublished.has(wt.head))withheld++;
      else{row.detachedRef=`${prefix}/detached/${wt.key}`;refs.set(row.detachedRef,wt.head);}
    }
    if(wt.dirty){
      if(wipReason)row.wipSkipped=wipReason;
      else{
        const ref=`${prefix}/wip/${wt.key}`,expectedWip=expected?.get(ref);
        const snapshotInput={worktreePath:wt.path,scratchDir:join(deps.scratchRoot,manifest.backupId,`${scan.itemKey.slice(0,12)}-${wt.key}`),
          identity:identity!,filters:scan.filters,lfs:scan.lfs,limits:deps.snapshotLimits};
        let snap=await snapshotWorktree(deps.runner,snapshotInput);
        if(expectedWip&&'wip' in snap&&snap.wip!==expectedWip){
          snap=await snapshotWorktree(deps.runner,{...snapshotInput,legacy:{backupId:manifest.backupId,createdAt:manifest.createdAt}});
        }
        if('skipped' in snap)row.wipSkipped=snap.skipped;
        else{row.wipRef=ref;row.wip=snap.wip;row.index=snap.index;refs.set(ref,snap.wip);anyWip=true;}
      }
    }
    item.worktrees.push(row);
  }
  item.identity=anyWip?identity!.source:null;
  // A worktree whose uncommitted work was left out is reported even when another worktree's was carried.
  const wipSkipped=item.worktrees.find(w=>w.wipSkipped)?.wipSkipped??null;
  item.wip={included:anyWip,skipped:wipSkipped??(anyWip?null:wipReason)};
  if(withheld)item.publicWithheld=withheld;
  stopped();
  for(const wt of scan.worktrees)if(await worktreeFingerprint(deps.runner,wt.path,withStatus)!==before.get(wt.key)){
    stopped();
    return {...item,result:{status:'failed',code:'WORKTREE_CHANGED',verifiedAt:null}};
  }
  stopped();
  // Nothing to send is benign only when nothing was held back.
  if(!refs.size)return skipped(item,withheld?'PUBLIC_BRANCHES_WITHHELD':wipSkipped??'NOTHING_TO_BACK_UP');
  // A person-chosen resend of an unknown item goes to the same refs with the same SHAs, or not at all.
  if(expected&&!sameRefs(refs,expected))return {...item,result:{status:'failed',code:'RETRY_SHA_CHANGED',verifiedAt:null}};
  if(deps.captureCloud)return {...item,result:await deps.captureCloud({scan,item,refs})};
  if(!remote)throw new Error('Missing backup remote');
  const outgoing=await scanOutgoingObjects(deps.runner,scan.repoRoot,[...new Set(refs.values())]);
  stopped();
  if(!outgoing.ok)return {...item,blockedFiles:outgoing.files,result:{status:'failed',code:outgoing.code,verifiedAt:null}};
  // Write ahead: once git may send, the item is unknown until the read after the push settles it.
  const outcome=await pushBackupRefs(remote,refs,deps.now,{beforePush:async()=>{
    stopped();
    await deps.store.recordItem(manifest.backupId,{...item,result:{status:'unknown',code:'PUSH_IN_FLIGHT',verifiedAt:null}});
  }});
  return {...item,result:{status:outcome.status,code:outcome.code,verifiedAt:outcome.verifiedAt}};
}

function overallStatus(items:readonly DeviceBackupManifestItem[]):Exclude<DeviceBackupStatus,'running'>{
  const real=items.filter(i=>!(i.result.status==='skipped'&&BENIGN_SKIPS.has(i.result.code??'')));
  if(real.every(i=>i.result.status==='pushed'))return 'complete';
  return real.some(i=>i.result.status==='pushed'||i.result.status==='unknown'||i.result.status==='skipped')?'partial':'failed';
}

const projectNames=(items:readonly DeviceBackupManifestItem[])=>{
  const names=items.map(i=>i.name);
  return names.length>10?`${names.slice(0,10).join(', ')} 외 ${names.length-10}개`:names.join(', ');
};

/** The person's to-do list after a backup: what a backup deliberately does not carry. Names only. */
export function deviceBackupChecklist(items:readonly DeviceBackupManifestItem[]):string[]{
  const out:string[]=[];
  const left=items.filter(i=>i.result.status==='failed'||(i.result.status==='skipped'&&!BENIGN_SKIPS.has(i.result.code??'')));
  if(left.length)out.push(`이번 백업에 들어가지 않은 프로젝트: ${projectNames(left)}. 옛 기기를 정리하기 전에 원격 저장소를 연결해 다시 백업하거나 직접 옮기세요.`);
  const withheld=items.filter(i=>(i.publicWithheld??0)>0);
  if(withheld.length)out.push(`공개 저장소라 원격에 아직 없는 브랜치를 올리지 않은 프로젝트: ${projectNames(withheld)}. 옛 기기를 정리하기 전에 직접 옮기세요.`);
  const truncated=items.filter(i=>i.truncated);
  if(truncated.length)out.push(`목록이 길어 브랜치·워크트리 일부를 기록하거나 올리지 못했을 수 있는 프로젝트: ${projectNames(truncated)}. 옛 기기를 정리하기 전에 직접 확인하세요.`);
  const secrets=items.reduce((n,i)=>n+i.ignoredSecretNames.length,0);
  if(secrets)out.push(`비밀 파일 ${secrets}개는 올리지 않았습니다. 새 기기에서 이름 목록을 보고 직접 다시 만드세요.`);
  const linked=items.reduce((n,i)=>n+i.worktrees.filter(w=>w.key!=='main').length,0);
  if(linked)out.push(`연결된 워크트리 ${linked}개는 새 기기에서 자동으로 만들지 않습니다. 필요한 것만 다시 만드세요.`);
  if(items.some(i=>i.lfs))out.push('Git LFS를 쓰는 저장소가 있습니다. LFS 파일은 이번 백업에 들어가지 않았습니다.');
  if(items.some(i=>i.submodules.length))out.push('서브모듈의 커밋하지 않은 작업은 들어가지 않았습니다.');
  if(items.some(i=>i.result.status==='unknown'))out.push('결과를 모르는 저장소가 있습니다. 자동으로 다시 보내지 않았습니다. 확인한 뒤 그 항목만 다시 보내세요.');
  if(items.some(i=>i.result.code==='SECRET_DETECTED'))out.push('비밀이 감지된 저장소는 올리지 않았습니다. 보고에 적힌 파일을 정리한 뒤 다시 백업하세요.');
  out.push('CLI 로그인(gh·claude·codex 등), 휴대폰 연결, 기기 키는 옮기지 않습니다. 새 기기에서 다시 연결하세요.');
  return out;
}

/** The refs and SHAs an item recorded, for comparing a retried item before anything is sent. */
export function manifestItemRefs(item:DeviceBackupManifestItem):Map<string,string>{
  const out=new Map<string,string>();
  for(const b of item.branches)out.set(b.ref,b.sha);
  for(const w of item.worktrees){if(w.detachedRef&&w.head)out.set(w.detachedRef,w.head);if(w.wipRef&&w.wip)out.set(w.wipRef,w.wip);}
  return out;
}
function sameRefs(a:ReadonlyMap<string,string>,b:ReadonlyMap<string,string>):boolean{
  return a.size===b.size&&[...a].every(([ref,sha])=>b.get(ref)===sha);
}
function unscannedItem(project:DeviceBackupProjectInput,code:string,status:'skipped'|'failed'):DeviceBackupManifestItem{
  return {itemKey:deviceBackupItemKey(project.portId),name:project.name,memoryId:project.memoryId??null,rootKey:null,relPath:null,repoKey:null,visibility:null,repositoryId:null,
    defaultBranch:null,currentBranch:null,branches:[],worktrees:[],wip:{included:false,skipped:null},ignoredSecretNames:[],lfs:false,submodules:[],filters:false,
    memory:{tracking:'absent'},identity:null,authorWarning:null,blockedFiles:[],result:{status,code,verifiedAt:null},truncated:false};
}

/** Run (or resume) one backup. Returns the final manifest. Never throws for one project's failure. */
export async function runDeviceBackup(deps:DeviceBackupRunDeps,input:DeviceBackupRunInput):Promise<DeviceBackupManifest>{
  const now=deps.now??(()=>new Date());
  let manifest:DeviceBackupManifest;
  if(input.backupId){
    const existing=deps.store.read(input.backupId);
    if(!existing)throw Object.assign(new Error('백업 기록이 없습니다.'),{code:'DEVICE_BACKUP_NOT_FOUND'});
    if(existing.planHash!==input.planHash)throw Object.assign(new Error('이어서 실행할 백업의 계획이 다릅니다.'),{code:'DEVICE_BACKUP_PLAN_MISMATCH'});
    manifest=await deps.store.reopen(input.backupId);
  }else{
    if(input.newBackupId!==undefined&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(input.newBackupId))
      throw Object.assign(new Error('백업 ID를 확인하세요.'),{code:'DEVICE_BACKUP_ID_INVALID'});
    const backupId=input.newBackupId??randomUUID(),createdAt=now().toISOString();
    manifest=await deps.store.create({version:1,backupId,profileId:deps.profileId,sourceDeviceId:deps.deviceId,seat:deps.seat,platform:deps.platform,appBuild:deps.appBuild,
      createdAt,finishedAt:null,status:'running',planHash:input.planHash,refPrefix:deviceBackupRefPrefix(deps.seat,createdAt,backupId),
      roots:deps.roots.map(r=>({rootKey:r.rootKey,name:r.name})),items:[],checklist:[]});
  }
  const retry=new Set(input.retryUnknownItemKeys??[]),seen=new Set<string>();
  // The plan's own skips are part of the result: a project left behind makes the backup partial, never complete.
  for(const {project,reason} of input.skipped??[]){
    const item=unscannedItem(project,reason,'skipped'),previous=manifest.items.find(i=>i.itemKey===item.itemKey);
    if(previous?.result.status==='skipped'&&previous.result.code===reason)continue;
    manifest=await deps.store.recordItem(manifest.backupId,item);
    deps.onItem?.(item);
  }
  try{
    for(const entry of input.projects){
      if(deps.signal?.aborted)break;
      const key=deviceBackupItemKey(entry.project.portId),previous=manifest.items.find(i=>i.itemKey===key);
      if(previous?.result.status==='pushed')continue;
      // An unknown outcome is never sent again on its own; only the person's per-item choice resends it.
      if(previous?.result.status==='unknown'&&!retry.has(key))continue;
      // 「고른 항목만 다시 보내기」: the chosen unknown items and projects not attempted yet, never a failed or skipped one.
      if(retry.size&&previous&&previous.result.status!=='unknown')continue;
      const expected=previous?.result.status==='unknown'?manifestItemRefs(previous):undefined;
      let item:DeviceBackupManifestItem;
      try{item=await deps.withLease(entry.project.folderPath,()=>backupOne(deps,manifest,entry,seen,expected));}
      catch(error){
        // Cut off by shutdown before git could send: no row, so 「이어서 실행」 runs it from the start.
        if(deps.signal?.aborted)break;
        const busy=(error as {code?:unknown})?.code==='WORKSPACE_LEASE_BUSY';
        item=unscannedItem(entry.project,busy?'LOCK_BUSY':'BACKUP_FAILED',busy?'skipped':'failed');
      }
      manifest=await deps.store.recordItem(manifest.backupId,item);
      deps.onItem?.(item);
    }
  }finally{
    rmSync(join(deps.scratchRoot,manifest.backupId),{recursive:true,force:true});
  }
  // Interrupted: stays `running` (the screen offers 「이어서 실행」) instead of judging projects that never ran.
  if(deps.signal?.aborted)return manifest;
  return deps.store.finish(manifest.backupId,overallStatus(manifest.items),now().toISOString(),deviceBackupChecklist(manifest.items));
}
