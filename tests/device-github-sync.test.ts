import {afterEach,expect,test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDeviceGitRunner} from '../src/deviceGitRunner';
import {createDeviceGithubSync,type DeviceGithubSyncDeps,type GithubSyncJob,type GithubSyncPreview} from '../src/deviceGithubSync';

const directories:string[]=[];
afterEach(()=>{for(const path of directories.splice(0))rmSync(path,{recursive:true,force:true});});
const git=(cwd:string,...args:string[])=>execFileSync('git',['-C',cwd,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();

async function fixture(){
  const root=mkdtempSync(join(tmpdir(),'atz-github-sync-'));directories.push(root);
  const local=(name:string,withFiles:boolean)=>{
    const dir=join(root,name);mkdirSync(dir);
    git(dir,'init','-b','main');git(dir,'config','user.email','fixture@example.com');git(dir,'config','user.name','Fixture');
    if(withFiles){writeFileSync(join(dir,'tracked.txt'),'committed');git(dir,'add','tracked.txt');}
    git(dir,'commit','--allow-empty','-m','Initial');
    return dir;
  };
  const dirty=local('베러피클',false),existing=local('Existing',true),fresh=local('Fresh',true);
  writeFileSync(join(dirty,'working.txt'),'not staged');
  writeFileSync(join(existing,'local.txt'),'not staged');
  const runner=await createDeviceGitRunner(root);
  const projects=[{id:'dirty',name:'베러피클',folderPath:dirty,githubRepositories:[]},
    {id:'existing',name:'Existing',folderPath:existing,githubRepositories:['https://github.com/owner/Existing']},
    {id:'fresh',name:'Fresh',folderPath:fresh,githubRepositories:[]}];
  const transferred:string[]=[],provisioned:string[]=[],registered:string[]=[];
  const remoteHeads=new Map<string,string>();
  const planToProject=new Map<string,string>();
  const state:DeviceGithubSyncDeps={
    runner:async()=>runner,inventory:async()=>projects,withLease:(_folder,work)=>work(),
    register:async(project,repository)=>{registered.push(project.id+' '+repository);},
    push:{
      syncTarget:async targetId=>({accountId:'account',canCreate:targetId!=='existing',createRemote:'origin',
        remote:targetId==='existing'?{name:'origin',repository:'owner/Existing'}:null}),
      provisionSyncRepository:async({targetId,name})=>{provisioned.push(targetId);return {repository:'owner/'+name,accountId:'pinned-account'};},
      prepare:async(targetId,accountId,remote,folderPath)=>{
        const project=projects.find(p=>p.id===targetId)!;
        expect(accountId).toBe(targetId==='fresh'?'pinned-account':'account');
        const id='plan-'+targetId;
        planToProject.set(id,targetId);
        return {id,targetId,projectLabel:project.name,accountId,accountLabel:'Owner',identity:'owner',remote,repository:'owner/'+project.name,
          branch:'main',head:git(folderPath!,'rev-parse','HEAD'),expiresAt:Date.now()+60_000};
      },
      readPreparedBranch:async id=>remoteHeads.get(planToProject.get(id)!)??null,
      execute:async(targetId,planId,requestId,branchOnly)=>{
        expect(branchOnly).toBe(true);
        const project=projects.find(p=>p.id===targetId)!;
        const commit=git(project.folderPath,'rev-parse','HEAD');
        transferred.push(targetId);remoteHeads.set(targetId,commit);
        return {replayed:false,targetId,planId,requestId,commit,branch:'main',repository:'owner/'+project.name,state:'completed',fingerprint:'test',at:Date.now()};
      },
      releaseSyncPlan:()=>{},
    },
  };
  return {host:createDeviceGithubSync(state),transferred,provisioned,registered,dirty,existing,fresh,remoteHeads};
}
const preview=async(host:ReturnType<typeof createDeviceGithubSync>)=>
  (await host.manage({op:'github-sync-preview'}) as {preview:GithubSyncPreview}).preview;
async function waitForResult(host:ReturnType<typeof createDeviceGithubSync>){
  for(let i=0;i<100;i++){
    const {job}=await host.manage({op:'github-sync-status'}) as {job:GithubSyncJob};
    if(!job.running)return job;
    await Bun.sleep(20);
  }
  throw new Error('Sync did not settle');
}

test('reviews uncommitted-only projects before sending, provisions privately, and verifies each selected branch',async()=>{
  const f=await fixture();
  const review=await preview(f.host);
  expect(review.rows.map(row=>[row.id,row.decision,row.dirty])).toEqual([
    ['dirty','uncommitted-only',1],['existing','push',1],['fresh','create',0],
  ]);
  expect(f.transferred).toEqual([]);
  await expect(f.host.manage({op:'github-sync-start',previewId:review.id,selected:['dirty']})).rejects.toThrow('동기화할 프로젝트');
  await f.host.manage({op:'github-sync-start',previewId:review.id,selected:['existing','fresh']});
  await expect(f.host.manage({op:'github-sync-start',previewId:review.id,selected:['existing']})).rejects.toThrow();
  const job=await waitForResult(f.host);
  expect(job.rows.map(row=>[row.id,row.outcome,row.remoteHead])).toEqual([
    ['dirty',undefined,undefined],['existing','pushed',git(f.existing,'rev-parse','HEAD')],['fresh','pushed',git(f.fresh,'rev-parse','HEAD')],
  ]);
  expect(f.transferred).toEqual(['existing','fresh']);
  expect(f.provisioned).toEqual(['fresh']);
  expect(f.registered).toEqual(['fresh owner/Fresh']);
  expect(git(f.dirty,'status','--porcelain')).toBe('?? working.txt');
  expect(git(f.existing,'status','--porcelain')).toBe('?? local.txt');
});

test('a new local commit after review is skipped while an equal remote is reported without a second push',async()=>{
  const f=await fixture();
  const first=await preview(f.host);
  f.remoteHeads.set('existing',git(f.existing,'rev-parse','HEAD'));
  git(f.fresh,'commit','--allow-empty','-m','New after preview');
  await f.host.manage({op:'github-sync-start',previewId:first.id,selected:['existing','fresh']});
  const result=await waitForResult(f.host);
  expect(result.rows.map(row=>row.outcome)).toEqual([undefined,'current','changed']);
  expect(f.transferred).toEqual([]);
  expect(f.provisioned).toEqual([]);
});
