import {afterAll,beforeAll,describe,expect,test} from 'bun:test';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,realpathSync,rmSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {collectWorktreeObservations} from '../src/projectGitRead';
import {acquireWorkspaceDirectoryLease,acquireWorkspaceLease,type WorkspaceLease} from '../src/workspaceLease';
import type {ContextSession} from '../src/contextSessionMemoryPath';
import {normalizeWorktreeReview,parseWorktreeReviewStatus,rebuildableIgnoredPath,reviewWorktrees,worktreeRemovalOutcome,
  worktreeRemovalRefusal,worktreeReviewAdvice,WORKTREE_REVIEW_STATUS_ARGS,type WorktreeReview,type WorktreeReviewRow} from '../src/worktreeCleanupRules';
import {listenerDirectories,parseLsofCwds,parseLsofPids,pathInside,runningSessionFolders,worktreeDirectoryLeaseHeld,worktreeLeaseHeldByOtherJob,
  worktreeRegisteredProjects,worktreeUseReasons} from '../src/worktreeCleanupReviewServer';
import {parseGitWorktreePorcelain} from '../git-worktree-list';

/**
 * Every repository here is a temporary one this test creates (with a local bare origin for origin/HEAD); nothing reviews or
 * removes a worktree of this checkout.
 */
let root='',repo='',appData='';
const env:Record<string,string>={};
for(const [key,value] of Object.entries(process.env))if(value!==undefined&&!key.startsWith('GIT_'))env[key]=value;
function git(cwd:string,...args:string[]):string{
  const run=Bun.spawnSync(['git',...args],{cwd,env});
  if(run.exitCode!==0)throw new Error(`git ${args.join(' ')} failed: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}
/** The user's own git, as the server's runGitForStatus (which trims its output). */
async function userGit(cwd:string,args:readonly string[]){
  const run=Bun.spawnSync(['git',...args],{cwd,env});
  return {ok:run.exitCode===0,stdout:run.stdout.toString().trim()};
}
const wt=(name:string)=>join(root,name);
const OLD=new Date('2026-01-02T00:00:00Z');
let lease:WorkspaceLease|null=null;

beforeAll(async()=>{
  root=realpathSync(mkdtempSync(join(tmpdir(),'atz-wt-review-')));
  Object.assign(env,{GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',HOME:root,LC_ALL:'C',GIT_TERMINAL_PROMPT:'0',
    GIT_AUTHOR_NAME:'tester',GIT_AUTHOR_EMAIL:'tester@example.invalid',GIT_COMMITTER_NAME:'tester',GIT_COMMITTER_EMAIL:'tester@example.invalid'});
  appData=join(root,'app-data');mkdirSync(appData);
  git(root,'init','-q','--bare','-b','main','origin.git');
  repo=join(root,'repo');git(root,'init','-q','-b','main','repo');
  writeFileSync(join(repo,'.gitignore'),'node_modules/\n.env\ndist\n');
  writeFileSync(join(repo,'a.txt'),'a\n');
  git(repo,'add','.');git(repo,'commit','-qm','init');
  git(repo,'remote','add','origin',join(root,'origin.git'));
  git(repo,'push','-q','-u','origin','main');
  git(repo,'remote','set-head','origin','main');
  const add=(name:string)=>git(repo,'worktree','add','-q','-b',name,wt(name));
  add('wt-merged');
  add('wt-modules');mkdirSync(join(wt('wt-modules'),'node_modules','pkg'),{recursive:true});writeFileSync(join(wt('wt-modules'),'node_modules','pkg','i.js'),'x');
  add('wt-env');writeFileSync(join(wt('wt-env'),'.env'),'SECRET=1\n');
  add('wt-dirty');writeFileSync(join(wt('wt-dirty'),'a.txt'),'changed\n');
  add('wt-untracked');writeFileSync(join(wt('wt-untracked'),'new.txt'),'new\n');
  add('wt-locked');git(repo,'worktree','lock','--reason','another session',wt('wt-locked'));
  add('wt-unique');writeFileSync(join(wt('wt-unique'),'u.txt'),'u\n');git(wt('wt-unique'),'add','.');git(wt('wt-unique'),'commit','-qm','unique');
  add('wt-stale');writeFileSync(join(wt('wt-stale'),'s.txt'),'s\n');git(wt('wt-stale'),'add','.');
  Bun.spawnSync(['git','commit','-qm','stale'],{cwd:wt('wt-stale'),env:{...env,GIT_COMMITTER_DATE:OLD.toISOString(),GIT_AUTHOR_DATE:OLD.toISOString()}});
  utimesSync(join(repo,'.git','worktrees','wt-stale','index'),OLD,OLD);
  add('wt-running');
  add('wt-leased');
  add('wt-missing');rmSync(wt('wt-missing'),{recursive:true,force:true});
  lease=await acquireWorkspaceLease({workspacePath:wt('wt-leased'),appDataDir:appData,gitExecutable:'/usr/bin/git'});
});
afterAll(()=>{
  try{lease?.release();}catch{}
  if(root&&root.includes('atz-wt-review-'))rmSync(root,{recursive:true,force:true});
});

const deps=(overrides:Partial<Parameters<typeof reviewWorktrees>[1]>={})=>({
  collect:(path:string)=>collectWorktreeObservations(path),
  status:(path:string)=>userGit(path,WORKTREE_REVIEW_STATUS_ARGS),
  inUse:async(paths:readonly string[])=>({byPath:new Map(paths.map(path=>[path,path===wt('wt-running')?['워크룸 작업 세션 1개']:[]])),complete:true,
    registered:new Set<string>()}),
  leaseHeld:(path:string)=>worktreeDirectoryLeaseHeld(appData,path),
  ...overrides,
});
async function review(overrides:Partial<Parameters<typeof reviewWorktrees>[1]>={}):Promise<WorktreeReview>{
  const result=await reviewWorktrees(repo,deps(overrides));
  if(!result.ok)throw new Error(result.error);
  return result.review;
}
const byName=(rows:readonly WorktreeReviewRow[])=>Object.fromEntries(rows.map(row=>[row.name,row]));

describe('worktree cleanup review on temporary repositories', () => {
  test('offers only merged, clean worktrees and the missing folder; every other one says why', async () => {
    const {rows,summary,defaultReliable,defaultBranch}=await review();
    const named=byName(rows);
    expect(defaultReliable).toBe(true);
    expect(defaultBranch).toBe('main');
    expect(rows.some(row=>row.path===repo)).toBe(false);
    // Eleven linked worktrees; the one whose folder is gone does not count against the budget.
    expect(summary.linked).toBe(10);
    expect(rows.filter(row=>row.removable).map(row=>row.name).sort()).toEqual(['wt-merged','wt-missing','wt-modules']);
    expect(named['wt-merged']!.group).toBe('removable');
    expect(named['wt-modules']!.protections).toEqual([]);
    expect(named['wt-missing']!.group).toBe('prune');
    expect(named['wt-dirty']!.protections).toContain('dirty');
    expect(named['wt-untracked']!.protections).toContain('dirty');
    expect(named['wt-locked']!.protections).toContain('locked');
    expect(named['wt-running']!.protections).toContain('running');
    expect(named['wt-running']!.inUse).toEqual(['워크룸 작업 세션 1개']);
    expect(named['wt-leased']!.protections).toContain('lease');
    expect(worktreeReviewAdvice(named['wt-leased']!)).toContain('도구 및 설정 → 작업공간 잠금 복구');
    expect(named['wt-env']!.protections).toEqual(['ignored']);
    expect(named['wt-env']!.ignoredSample).toEqual(['.env']);
    expect(named['wt-unique']!.group).toBe('active');
    expect(named['wt-unique']!.uniqueCommits).toBe(1);
    expect(named['wt-stale']!.group).toBe('decide');
    expect(worktreeReviewAdvice(named['wt-stale']!)).toBe('고유 커밋 1개 — 머지하거나, 이유를 남기고 정리하세요');
    for(const row of rows.filter(row=>row.group==='protected'||row.group==='decide'||row.group==='active'))expect(row.removable).toBe(false);
    // The heads the removal will compare.
    expect(named['wt-merged']!.head).toMatch(/^[0-9a-f]{40}$/);
  });

  test('the removal re-check removes only what the review offered and refuses the rest with a code', async () => {
    const reviewed=await review();
    const outcomes:Record<string,string>={};
    for(const row of reviewed.rows){
      // The order of /api/git-worktree-remove: registered → locked → missing (prune) → dirty → re-check → remove (never --force).
      const target=parseGitWorktreePorcelain(git(repo,'worktree','list','--porcelain')).find(entry=>entry.path===row.path);
      if(!target){outcomes[row.name]='WORKTREE_NOT_REGISTERED';continue;}
      if(target.locked){outcomes[row.name]='WORKTREE_LOCKED';continue;}
      if(!existsSync(target.path)){git(repo,'worktree','prune','--expire','now');outcomes[row.name]='pruned';continue;}
      const dirty=await userGit(target.path,['status','--porcelain=v1','--untracked-files=all','--','.']);
      if(!dirty.ok||dirty.stdout){outcomes[row.name]='WORKTREE_DIRTY';continue;}
      const ignored=await userGit(target.path,WORKTREE_REVIEW_STATUS_ARGS);
      const refusal=worktreeRemovalRefusal({head:target.head??null,expectedHead:row.head??undefined,
        inUse:row.path===wt('wt-running')?['워크룸 작업 세션 1개']:[],useChecked:true,lease:worktreeDirectoryLeaseHeld(appData,target.path),
        ignored:ignored.ok?parseWorktreeReviewStatus(ignored.stdout).ignored:null});
      if(refusal){outcomes[row.name]=refusal.code;continue;}
      if(!row.removable){outcomes[row.name]='not offered';continue;}
      git(repo,'worktree','remove',target.path);
      outcomes[row.name]=existsSync(target.path)?'still there':'removed';
    }
    expect(outcomes).toEqual({
      'wt-merged':'removed','wt-modules':'removed','wt-missing':'pruned',
      'wt-dirty':'WORKTREE_DIRTY','wt-untracked':'WORKTREE_DIRTY','wt-locked':'WORKTREE_LOCKED',
      'wt-running':'WORKTREE_IN_USE','wt-leased':'WORKTREE_IN_USE','wt-env':'WORKTREE_HAS_IGNORED_FILES',
      'wt-unique':'not offered','wt-stale':'not offered',
    });
    for(const kept of ['wt-dirty','wt-untracked','wt-locked','wt-running','wt-leased','wt-env','wt-unique','wt-stale'])expect(existsSync(wt(kept))).toBe(true);
    expect(existsSync(join(wt('wt-env'),'.env'))).toBe(true);
    // 「머지된 브랜치도 지우기」 uses `git branch -d`: a merged branch goes, a branch with its own commit stays.
    expect(Bun.spawnSync(['git','branch','-d','--','wt-merged'],{cwd:repo,env}).exitCode).toBe(0);
    git(repo,'branch','unmerged-x','wt-unique');
    expect(Bun.spawnSync(['git','branch','-d','--','unmerged-x'],{cwd:repo,env}).exitCode).not.toBe(0);
    expect(git(repo,'branch','--list','unmerged-x')).toContain('unmerged-x');
  });

  test('a commit made after the review is refused as moved', async () => {
    git(repo,'worktree','add','-q','-b','wt-moved',wt('wt-moved'));
    const seen=byName((await review()).rows)['wt-moved']!;
    expect(seen.removable).toBe(true);
    writeFileSync(join(wt('wt-moved'),'later.txt'),'later\n');git(wt('wt-moved'),'add','.');git(wt('wt-moved'),'commit','-qm','later');
    const now=parseGitWorktreePorcelain(git(repo,'worktree','list','--porcelain')).find(entry=>entry.path===wt('wt-moved'))!;
    expect(worktreeRemovalRefusal({head:now.head??null,expectedHead:seen.head!,inUse:[],useChecked:true,lease:false,ignored:[]})?.code).toBe('WORKTREE_MOVED');
  });

  test('a released lease no longer protects; an unreadable use check protects everything', async () => {
    expect(worktreeDirectoryLeaseHeld(appData,wt('wt-leased'))).toBe(true);
    lease?.release();lease=null;
    expect(worktreeDirectoryLeaseHeld(appData,wt('wt-leased'))).toBe(false);
    const blind=await review({inUse:async()=>{throw new Error('lsof failed');}});
    expect(blind.useChecked).toBe(false);
    for(const row of blind.rows.filter(row=>!row.missing)){
      expect(row.protections).toContain('use-unknown');
      expect(row.removable).toBe(false);
    }
    expect(worktreeRemovalRefusal({head:null,inUse:[],useChecked:false,lease:false})?.code).toBe('WORKTREE_IN_USE_UNCHECKED');
  });

  test('a project registered at one of the linked worktrees never offers its own folder', async () => {
    git(repo,'worktree','add','-q','-b','wt-project',wt('wt-project'));
    const result=await reviewWorktrees(wt('wt-project'),deps());
    if(!result.ok)throw new Error(result.error);
    const own=byName(result.review.rows)['wt-project']!;
    expect(own.protections).toEqual(['project-folder']);
    expect(own.removable).toBe(false);
    expect(byName(result.review.rows)['wt-moved']).toBeDefined();
  });

  test('an unreadable status or git list is never treated as clean', async () => {
    const failing=await review({status:async()=>({ok:false,stdout:''})});
    for(const row of failing.rows.filter(row=>!row.missing)){expect(row.protections).toContain('unknown');expect(row.removable).toBe(false);}
    expect(worktreeRemovalRefusal({head:null,inUse:[],useChecked:true,lease:false,ignored:null})?.code).toBe('WORKTREE_HAS_IGNORED_FILES');
    const result=await reviewWorktrees(repo,deps({collect:async()=>({ok:false})}));
    expect(result).toEqual({ok:false,code:'WORKTREE_LIST_FAILED',error:'워크트리 상태를 읽지 못했습니다 — 아무것도 지우지 않았습니다'});
  });

  test('the removal of a project registered at that very worktree is not refused by its own workspace lock', async () => {
    git(repo,'worktree','add','-q','-b','wt-self',wt('wt-self'));
    // /api/git-worktree-remove with folderPath === worktreePath: the dispatcher leases folderPath before the route runs
    // (WORKSPACE_MUTATION_PATH_FIELD), and every lease takes that folder's directory lock first.
    const own=await acquireWorkspaceLease({workspacePath:wt('wt-self'),appDataDir:appData,gitExecutable:'/usr/bin/git'});
    try{
      // The lock file is there — it is the request's own.
      expect(worktreeDirectoryLeaseHeld(appData,wt('wt-self'))).toBe(true);
      expect(worktreeLeaseHeldByOtherJob(appData,wt('wt-self'),own)).toBe(false);
      const target=parseGitWorktreePorcelain(git(repo,'worktree','list','--porcelain')).find(entry=>entry.path===wt('wt-self'))!;
      expect(worktreeRemovalRefusal({head:target.head??null,inUse:[],useChecked:true,lease:worktreeLeaseHeldByOtherJob(appData,target.path,own)})).toBeNull();
      git(repo,'worktree','remove',target.path);
      expect(existsSync(wt('wt-self'))).toBe(false);
    }finally{own.release();}
  });

  test('a lock another job holds on the worktree still refuses, whatever folder the request leased', async () => {
    git(repo,'worktree','add','-q','-b','wt-other-job',wt('wt-other-job'));
    // A directory-only lease (no family lock), so the request can still lease the primary the way the review's removal does.
    const other=await acquireWorkspaceDirectoryLease({workspacePath:wt('wt-other-job'),appDataDir:appData});
    const own=await acquireWorkspaceLease({workspacePath:repo,appDataDir:appData,gitExecutable:'/usr/bin/git'});
    try{
      expect(worktreeLeaseHeldByOtherJob(appData,wt('wt-other-job'),own)).toBe(true);
      expect(worktreeLeaseHeldByOtherJob(appData,wt('wt-other-job'),null)).toBe(true);
      expect(worktreeRemovalRefusal({head:null,inUse:[],useChecked:true,lease:worktreeLeaseHeldByOtherJob(appData,wt('wt-other-job'),own)})?.code).toBe('WORKTREE_IN_USE');
    }finally{own.release();other.release();}
    expect(existsSync(wt('wt-other-job'))).toBe(true);
  });

  test('a worktree that is another registered project card folder is protected, and the review removal refuses it', async () => {
    git(repo,'worktree','add','-q','-b','wt-card',wt('wt-card'));
    git(repo,'worktree','add','-q','-b','wt-card-inside',wt('wt-card-inside'));
    // The card 「실행」 registers for a worktree (folderPath and worktreePath both the worktree), and one on a folder inside one.
    const cards=[{id:'parent_wt_card',folderPath:wt('wt-card'),worktreePath:wt('wt-card')},{id:'inside',folderPath:join(wt('wt-card-inside'),'frontend')},
      {id:'primary',folderPath:repo},{id:'windows',folderPath:'C:\\elsewhere'}];
    const registered=(paths:readonly string[])=>worktreeRegisteredProjects(paths,cards);
    expect([...registered([wt('wt-card'),wt('wt-card-inside'),wt('wt-merged-gone'),wt('wt-moved')])].sort()).toEqual([wt('wt-card'),wt('wt-card-inside')]);
    const reviewed=byName((await review({inUse:async paths=>({byPath:new Map(),complete:true,registered:registered(paths)})})).rows);
    for(const name of ['wt-card','wt-card-inside']){
      expect(reviewed[name]!.protections).toEqual(['registered-project']);
      expect(reviewed[name]!.removable).toBe(false);
      expect(worktreeReviewAdvice(reviewed[name]!)).toContain('프로젝트 목록의 워크트리 「삭제」');
    }
    expect(reviewed['wt-moved']!.protections).toEqual([]);
    expect(worktreeRemovalRefusal({head:null,inUse:[],useChecked:true,lease:false,registered:true})?.code).toBe('WORKTREE_REGISTERED_PROJECT');
    // The project reviewed from that worktree shows it as its own folder, not twice.
    const own=await reviewWorktrees(wt('wt-card'),deps({inUse:async paths=>({byPath:new Map(),complete:true,registered:registered(paths)})}));
    if(!own.ok)throw new Error(own.error);
    expect(byName(own.review.rows)['wt-card']!.protections).toEqual(['project-folder']);
  });

  test('the status reads share one budget and stop when the screen gives up; what is not read stays protected', async () => {
    let clock=Date.now();const reads:string[]=[];
    const slow=await review({now:()=>clock,status:async path=>{reads.push(path);clock+=31_000;return userGit(path,WORKTREE_REVIEW_STATUS_ARGS);}});
    expect(reads).toHaveLength(1);
    const unread=slow.rows.filter(row=>!row.missing&&row.path!==reads[0]);
    expect(unread.length).toBeGreaterThan(3);
    for(const row of unread){expect(row.protections).toContain('unknown');expect(row.removable).toBe(false);}
    const controller=new AbortController();controller.abort();
    let calls=0;
    const stopped=await review({signal:controller.signal,status:async path=>{calls++;return userGit(path,WORKTREE_REVIEW_STATUS_ARGS);}});
    expect(calls).toBe(0);
    for(const row of stopped.rows.filter(row=>!row.missing)){expect(row.protections).toContain('unknown');expect(row.removable).toBe(false);}
  });
});

describe('worktree cleanup review rules', () => {
  test('rebuildable ignored folders are not protected; anything else is', () => {
    // The server trims git's output, so the first entry may lose its leading space.
    expect(parseWorktreeReviewStatus('M a.txt\0!! node_modules/\0!! src-tauri/target/\0!! .DS_Store\0')).toEqual({dirty:true,ignored:[]});
    expect(parseWorktreeReviewStatus('!! .env\0!! config/local.json\0!! packages/a/node_modules/\0')).toEqual({dirty:false,ignored:['.env','config/local.json']});
    expect(parseWorktreeReviewStatus('')).toEqual({dirty:false,ignored:[]});
    expect(rebuildableIgnoredPath('dist/')).toBe(true);
    expect(rebuildableIgnoredPath('build/.env')).toBe(false);
  });

  test('a running thing is found by folder, not by name prefix', () => {
    expect(pathInside('/w/wt-1/src','/w/wt-1')).toBe(true);
    expect(pathInside('/w/wt-10','/w/wt-1')).toBe(false);
    const reasons=worktreeUseReasons(['/w/wt-1','/w/wt-2','/w/wt-3'],{workrooms:['/w/wt-1/app'],openSessions:['/w/wt-10','relative/path'],
      servers:[{folder:'/w/wt-2',port:5174}],listeners:['/w/wt-2','/w/wt-3/server']});
    expect(reasons.get('/w/wt-1')).toEqual(['워크룸 작업 세션 1개']);
    expect(reasons.get('/w/wt-2')).toEqual(['실행 중인 서버(포트 5174)']);
    expect(reasons.get('/w/wt-3')).toEqual(['포트를 연 프로그램 1개']);
  });

  test('only an AI session running now counts: a capture idle for hours does not block a removal', () => {
    const session=(extra:Record<string,unknown>)=>({sessionId:'s1',sourceAgent:'claude',cwd:'/w/wt-1',projectDir:null,threadSource:null,
      ageMs:2*3600_000,state:'idle',surfacePresence:'not-applicable',...extra}) as unknown as ContextSession;
    // A terminal or Workroom Claude session closed two hours ago: its status-line capture is still 'idle' for six hours.
    const ended=session({});
    expect(runningSessionFolders([ended])).toEqual([]);
    const reasons=worktreeUseReasons(['/w/wt-1'],{workrooms:[],openSessions:runningSessionFolders([ended]),servers:[],listeners:[]});
    expect(reasons.get('/w/wt-1')).toEqual([]);
    expect(worktreeRemovalRefusal({head:null,inUse:reasons.get('/w/wt-1')!,useChecked:true,lease:false})).toBeNull();
    // Written in the last five minutes, or a surface verified open: running.
    expect(runningSessionFolders([session({state:'active',ageMs:60_000})])).toEqual(['/w/wt-1','/w/wt-1']);
    expect(runningSessionFolders([session({surfacePresence:'live',projectDir:'/w/wt-2'})])).toEqual(['/w/wt-1','/w/wt-2']);
    expect(runningSessionFolders([session({state:'active',surfacePresence:'gone'}),session({state:'stale',surfacePresence:'live'}),
      session({state:'active',threadSource:'subagent'})])).toEqual([]);
    const live=worktreeUseReasons(['/w/wt-1'],{workrooms:[],openSessions:runningSessionFolders([session({state:'active',ageMs:60_000})]),servers:[],listeners:[]});
    expect(worktreeRemovalRefusal({head:null,inUse:live.get('/w/wt-1')!,useChecked:true,lease:false})?.code).toBe('WORKTREE_IN_USE');
  });

  test('lsof output is read strictly and the second call is skipped without listeners', async () => {
    expect(parseLsofPids('p101\0f7\0\np202\0f9\0\n')).toEqual(['101','202']);
    expect(()=>parseLsofPids('p101')).toThrow();
    expect([...parseLsofCwds('p101\0fcwd\0n/w/wt-1\0\np202\0fcwd\0n/w/gone (deleted)\0\n').entries()]).toEqual([['101','/w/wt-1']]);
    const calls:string[][]=[];
    expect(await listenerDirectories(async args=>{calls.push([...args]);return 'p55\0\n';},'55')).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(await listenerDirectories(async args=>args.includes('cwd')?'p77\0fcwd\0n/w/wt-1\0\n':'p77\0\n','1')).toEqual(['/w/wt-1']);
  });

  test('each removal answer becomes one of three results, and an unknown one is never a refusal', () => {
    expect(worktreeRemovalOutcome(200,{success:true,branchDeleted:true})).toEqual({state:'removed',branchDeleted:true});
    expect(worktreeRemovalOutcome(409,{code:'WORKTREE_IN_USE',error:'실행 중'})).toEqual({state:'refused',code:'WORKTREE_IN_USE',message:'실행 중',lease:null});
    expect(worktreeRemovalOutcome(409,{code:'WORKSPACE_LEASE_BUSY',error:'x'})).toMatchObject({state:'refused',lease:'busy',message:'다른 작업이 이 프로젝트를 쓰는 중입니다 — 끝난 뒤 다시 시도하세요'});
    expect(worktreeRemovalOutcome(409,{code:'WORKSPACE_LEASE_RECOVERY_REQUIRED'})).toMatchObject({state:'refused',lease:'recovery'});
    expect(worktreeRemovalOutcome(500,{code:'GIT_WORKTREE_STATUS_FAILED',error:'status'})).toMatchObject({state:'refused'});
    expect(worktreeRemovalOutcome(500,{code:'GIT_WORKTREE_REMOVE_TIMEOUT'}).state).toBe('unknown');
    expect(worktreeRemovalOutcome(500,{code:'GIT_WORKTREE_REMOVE_INCOMPLETE'}).state).toBe('unknown');
    expect(worktreeRemovalOutcome(500,null).state).toBe('unknown');
    expect(worktreeRemovalOutcome(502,{}).state).toBe('unknown');
  });

  test('an answer the screen cannot read is shown protected, never offered', () => {
    const review=normalizeWorktreeReview({rows:[
      {path:'/w/a',name:'a',group:'removable',removable:true,protections:[],head:'f'.repeat(40)},
      {path:'/w/b',name:'b',group:'removable',removable:true,protections:['running']},
      {path:'/w/c',name:'c',group:'mystery',removable:true,protections:[]},
      {path:'/w/d',name:'d',group:'prune',removable:false,protections:[]},
      {name:'no-path'},
    ],summary:{linked:4,state:'at-limit',limits:{recommendedMax:5,hardLimit:10,reviewDays:3,decideDays:7}}});
    const named=byName(review.rows);
    expect(review.rows.map(row=>row.name)).toEqual(['a','b','c','d']);
    expect(named.a!.removable).toBe(true);
    expect(named.b!.removable).toBe(false);
    expect(named.c).toMatchObject({removable:false,group:'protected',protections:['unknown']});
    expect(named.d).toMatchObject({removable:false,group:'protected',protections:['unknown']});
    expect(review.summary.state).toBe('at-limit');
  });
});

describe('module names', () => {
  test('no two TypeScript modules in src differ only by letter case or ts/tsx', () => {
    // On a case-insensitive Mac, Bun resolved `./worktreeCleanupReview` to the screen `WorktreeCleanupReview.tsx` instead of the
    // rules module, so the API server would have imported a React component. The rules live in worktreeCleanupRules.ts.
    const seen=new Map<string,string>(),clashes:string[]=[];
    for(const file of readdirSync(join(import.meta.dir,'..','src'))){
      const match=/^(.*)\.tsx?$/.exec(file);if(!match)continue;
      const name=match[1]!.toLowerCase();
      if(seen.has(name))clashes.push(`${seen.get(name)} ↔ ${file}`);else seen.set(name,file);
    }
    expect(clashes).toEqual([]);
  });
});
