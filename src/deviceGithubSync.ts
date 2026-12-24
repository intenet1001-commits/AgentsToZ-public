import {randomUUID} from 'node:crypto';
import {realpath} from 'node:fs/promises';
import {basename} from 'node:path';
import type {DeviceGitRunner} from './deviceGitRunner';
import {scanOutgoingObjects} from './deviceBackupPush';
import {githubRepositoryNameFromProject} from './githubRepositoryCreate';
import type {PlatformGithubPush} from './platformGithubPush';

export type GithubSyncDecision = 'push'|'create'|'uncommitted-only'|'empty'|'folder-unavailable'|'not-git'|'branch-required'|
  'destination-unavailable'|'upstream-mismatch'|'inspection-failed';
export type GithubSyncOutcome = 'waiting'|'checking'|'pushed'|'current'|'remote-ahead'|'remote-branch-missing'|'diverged'|
  'changed'|'blocked'|'failed'|'unconfirmed'|'not-selected';
export interface GithubSyncRow {
  id:string; name:string; branch:string|null; head:string|null; repository:string|null; dirty:number;
  decision:GithubSyncDecision; outcome?:GithubSyncOutcome; remoteHead?:string; created?:boolean;
  registrationPending?:boolean; files?:{path:string;reason:string}[]; issue?:'scan'|'github';
}
export interface GithubSyncPreview {id:string; rows:GithubSyncRow[]}
export interface GithubSyncJob {id:string; running:boolean; rows:GithubSyncRow[]}
export interface GithubSyncProject {id:string;name:string;folderPath:string;githubRepositories:string[]}
interface ReviewItem {row:GithubSyncRow; path?:string; remote?:string; account?:string; upstream?:string}
export interface DeviceGithubSyncDeps {
  inventory():Promise<GithubSyncProject[]>;
  runner():Promise<DeviceGitRunner>;
  push:Pick<PlatformGithubPush,'syncTarget'|'provisionSyncRepository'|'prepare'|'readPreparedBranch'|'execute'|'releaseSyncPlan'>;
  withLease<T>(folder:string,work:()=>Promise<T>):Promise<T>;
  register(project:GithubSyncProject,repository:string):Promise<void>;
}
export class DeviceGithubSyncError extends Error {
  readonly code='DEVICE_GITHUB_SYNC_REQUEST';
  constructor(message:string,readonly status=400){super(message);}
}
const PROJECT_LIMIT=256, REVIEW_TTL_MS=10*60_000;
const SHA=/^[0-9a-f]{40,64}$/;

async function review(deps:DeviceGithubSyncDeps,runner:DeviceGitRunner,project:GithubSyncProject):Promise<ReviewItem> {
  const row:GithubSyncRow={id:project.id,name:project.name,decision:'inspection-failed',branch:null,head:null,dirty:0,repository:null};
  const result:ReviewItem={row};
  const finish=(decision:GithubSyncDecision)=>{row.decision=decision;return result;};
  const cwd=await realpath(project.folderPath).catch(()=>null);
  if(!cwd)return finish('folder-unavailable');
  result.path=cwd;
  const git=(args:string[])=>runner.text(args,{cwd,timeoutMs:12_000,maxOutputBytes:8*1024*1024});
  const root=await git(['rev-parse','--show-toplevel']);
  if(root.code!==0||await realpath(root.stdout.trim()).catch(()=>null)!==cwd)return finish('not-git');
  const [status,branch,head]=await Promise.all([
    git(['status','--porcelain=v1','-z','--no-renames','--untracked-files=all']),
    git(['symbolic-ref','--quiet','--short','HEAD']),
    git(['rev-parse','--verify','HEAD']),
  ]);
  if(status.code!==0||status.overflow)return result;
  row.dirty=status.stdout.split('\0').filter(Boolean).length;
  row.branch=branch.code!==0?null:branch.stdout.trim()||null;
  row.head=head.code===0&&SHA.test(head.stdout.trim())?head.stdout.trim():null;
  if(!row.head)return finish(row.dirty?'uncommitted-only':'empty');
  if(!row.branch)return finish('branch-required');
  const tree=await git(['ls-tree','-z','--name-only',row.head]);
  if(tree.code!==0||tree.overflow)return result;
  if(!tree.stdout)return finish(row.dirty?'uncommitted-only':'empty');

  const target=await deps.push.syncTarget(project.id,cwd).catch(()=>null);
  if(!target)return finish('destination-unavailable');
  result.account=target.accountId;
  if(!target.remote){
    if(!target.canCreate||project.githubRepositories.length)return finish('destination-unavailable');
    result.remote=target.createRemote;
    return finish('create');
  }
  result.remote=target.remote.name;
  row.repository=target.remote.repository;
  const [remote,upstream]=await Promise.all([
    git(['config','--get','branch.'+row.branch+'.remote']),
    git(['config','--get','branch.'+row.branch+'.merge']),
  ]);
  if((remote.code!==0&&remote.code!==1)||(upstream.code!==0&&upstream.code!==1))return result;
  result.upstream=remote.stdout.trim()||upstream.stdout.trim()?'tracked':undefined;
  if(result.upstream&&(remote.stdout.trim()!==result.remote||upstream.stdout.trim()!=='refs/heads/'+row.branch))
    return finish('upstream-mismatch');
  return finish('push');
}

function unchanged(before:ReviewItem,after:ReviewItem) {
  return before.row.decision===after.row.decision&&before.row.branch===after.row.branch&&before.row.head===after.row.head&&
    before.row.repository===after.row.repository&&before.row.dirty===after.row.dirty&&before.path===after.path&&
    before.remote===after.remote&&before.account===after.account&&before.upstream===after.upstream;
}

async function syncOne(deps:DeviceGithubSyncDeps,runner:DeviceGitRunner,project:GithubSyncProject,before:ReviewItem,row:GithubSyncRow) {
  const checked=await review(deps,runner,project);
  const {path,account,remote}=checked;
  const {head,branch}=checked.row;
  if(!unchanged(before,checked)||!path||!account||!remote||!head||!branch){row.outcome='changed';return;}

  const acceptScan=async(previousTips:string[])=>{
    const scan=await scanOutgoingObjects(runner,path,[head],{previousTips});
    if(scan.ok)return true;
    row.outcome='blocked';row.issue='scan';row.files=scan.files;
    return false;
  };
  let repository=checked.row.repository;
  let pushAccount=account;
  if(checked.row.decision==='create'){
    if(!await acceptScan([]))return;
    const name=githubRepositoryNameFromProject({folderName:basename(path),projectName:project.name,projectId:project.id});
    const created=await deps.push.provisionSyncRepository({targetId:project.id,folderPath:path,accountId:account,name,remote,head,branch});
    repository=created.repository;pushAccount=created.accountId;
    row.repository=repository;row.created=true;
    await deps.register(project,repository).catch(()=>{row.registrationPending=true;});
  }
  const plan=await deps.push.prepare(project.id,pushAccount,remote,path);
  try{
    if(plan.head!==head||plan.branch!==branch||plan.repository.toLowerCase()!==repository?.toLowerCase()){
      row.outcome='changed';return;
    }
    const previous=await deps.push.readPreparedBranch(plan.id);
    if(previous)row.remoteHead=previous;
    if(previous===head){row.outcome='current';return;}
    if(!previous&&checked.upstream){row.outcome='remote-branch-missing';return;}
    if(previous){
      const includes=(a:string,b:string)=>runner.run(['merge-base','--is-ancestor',a,b],{cwd:path,timeoutMs:10_000}).then(r=>r.code);
      if(await includes(previous,head)!==0){
        row.outcome=await includes(head,previous)===0?'remote-ahead':'diverged';return;
      }
    }
    if(!row.created&&!await acceptScan(previous?[previous]:[]))return;
    try{await deps.push.execute(project.id,plan.id,randomUUID(),true);}catch{/* Confirm from the remote even if the push receipt was lost. */}
    row.outcome='unconfirmed';
    const confirmed=await deps.push.readPreparedBranch(plan.id).catch(()=>undefined);
    if(confirmed)row.remoteHead=confirmed;
    if(confirmed===head)row.outcome='pushed';
  }finally{deps.push.releaseSyncPlan(plan.id);}
}

export function createDeviceGithubSync(deps:DeviceGithubSyncDeps) {
  let reviewed:{id:string;expires:number;items:ReviewItem[]}|null=null;
  let pending:Promise<{preview:GithubSyncPreview}>|null=null;
  let job:GithubSyncJob|null=null;
  let closed=false;
  let controller:AbortController|null=null;

  async function preview(){
    const [runner,projects]=await Promise.all([deps.runner(),deps.inventory()]);
    if(projects.length>PROJECT_LIMIT)throw new DeviceGithubSyncError('동기화할 프로젝트가 256개를 넘습니다.');
    const items:ReviewItem[]=[];
    for(let i=0;i<projects.length;i+=4){
      items.push(...await Promise.all(projects.slice(i,i+4).map(project=>review(deps,runner,project).catch(():ReviewItem=>({
        row:{id:project.id,name:project.name,branch:null,head:null,repository:null,dirty:0,decision:'inspection-failed'},
      })))));
    }
    reviewed={id:randomUUID(),expires:Date.now()+REVIEW_TTL_MS,items};
    return {preview:{id:reviewed.id,rows:items.map(item=>item.row)}};
  }

  async function run(active:GithubSyncJob,items:ReviewItem[],signal:AbortSignal){
    try{
      const [runner,projects]=await Promise.all([deps.runner(),deps.inventory()]);
      const live=new Map(projects.map(project=>[project.id,project]));
      const scoped=runner.withSignal(signal);
      for(const [i,item] of items.entries()){
        if(signal.aborted)break;
        const row=active.rows[i]!;
        if(row.outcome!=='waiting')continue;
        const project=live.get(row.id),path=item.path;
        if(!project||!path){row.outcome='changed';continue;}
        row.outcome='checking';
        try{await deps.withLease(path,()=>syncOne(deps,scoped,project,item,row));}
        catch{row.outcome='failed';row.issue='github';}
      }
    }finally{
      for(const row of active.rows)if(row.outcome==='waiting'||row.outcome==='checking'){row.outcome='failed';row.issue='github';}
      active.running=false;
    }
  }

  function start(input:Record<string,unknown>){
    if(job?.running||closed)throw new DeviceGithubSyncError('동기화가 진행 중이거나 앱이 종료 중입니다.',409);
    const view=reviewed;
    if(!view||input.previewId!==view.id||view.expires<=Date.now())throw new DeviceGithubSyncError('프로젝트를 다시 확인하세요.',409);
    if(!Array.isArray(input.selected)||!input.selected.length||input.selected.length>PROJECT_LIMIT||
      !input.selected.every(id=>typeof id==='string'&&view.items.some(item=>item.row.id===id&&['push','create'].includes(item.row.decision))))
      throw new DeviceGithubSyncError('동기화할 프로젝트를 확인하세요.');
    const selected=new Set(input.selected);
    const active:GithubSyncJob={id:randomUUID(),running:true,rows:view.items.map(({row})=>({...row,
      outcome:selected.has(row.id)?'waiting':['push','create'].includes(row.decision)?'not-selected':undefined}))};
    reviewed=null;
    job=active;
    controller=new AbortController();
    void run(active,view.items,controller.signal).catch(()=>{});
    return {job:active};
  }

  return {
    async manage(input:Record<string,unknown>){
      switch(input.op){
        case 'github-sync-preview':
          if(job?.running||closed)throw new DeviceGithubSyncError('동기화가 진행 중이거나 앱이 종료 중입니다.',409);
          return pending??=(preview().finally(()=>{pending=null;}));
        case 'github-sync-start':return start(input);
        case 'github-sync-status':return {job};
        default:throw new DeviceGithubSyncError('지원하지 않는 GitHub 동기화 요청입니다.');
      }
    },
    shutdown(){closed=true;controller?.abort();},
  };
}
