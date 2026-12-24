import {afterAll,beforeAll,describe,expect,test} from 'bun:test';
import {randomUUID} from 'node:crypto';
import {existsSync,readFileSync,readdirSync,truncateSync,utimesSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DeviceGitRunner,ensureEmptyHooksDir} from '../src/deviceGitRunner';
import {DeviceBackupManifestStore,type DeviceBackupManifestItem} from '../src/deviceBackupManifest';
import {assertSafeBackupPushArgs,deviceBackupRefPrefix,fileBackupRemote,pushBackupRefs,scanOutgoingObjects,type DeviceBackupRemote} from '../src/deviceBackupPush';
import {buildDeviceBackupPlan,DEVICE_BACKUP_GITHUB_REFS_MEASURED,deviceBackupChecklist,runDeviceBackup,type DeviceBackupRunDeps} from '../src/deviceBackupRun';
import {scanDeviceBackupPreview,type DeviceBackupScanItem} from '../src/deviceBackupScan';
import {snapshotWorktree,WIP_FALLBACK_IDENTITY} from '../src/deviceBackupSnapshot';
import {GIT,git,makeRepo,removeDir,repositoryFingerprint,tempDir} from './helpers/deviceBackupRepos';

const FAKE_TOKEN='ghp_'+'Q'.repeat(36);
const SEAT='seat-2';
let root='',runner:DeviceGitRunner,appData='';
beforeAll(()=>{root=tempDir('run');appData=join(root,'.app-data');runner=new DeviceGitRunner(GIT,ensureEmptyHooksDir(join(root,'.hooks')));});
afterAll(()=>removeDir(root));

/** A file:// remote whose calls are counted; `pushMode` simulates an uncertain transport. */
function countedRemote(cwd:string,pushUrl:string,options:{visibility?:DeviceBackupRemote['visibility'];pushMode?:'real'|'lost'|'accepted-then-error';repoKey?:string}={}){
  const inner=fileBackupRemote(runner,cwd,pushUrl,options.repoKey??'file:test');
  const counts={push:0,lsRemote:0,pushedRefspecs:[] as string[]};
  const remote:DeviceBackupRemote={...inner,visibility:options.visibility??'LOCAL',
    async lsRemote(refs){counts.lsRemote++;return inner.lsRemote(refs);},
    async push(refspecs){
      counts.push++;counts.pushedRefspecs.push(...refspecs);
      if(options.pushMode==='lost')return {code:null,timedOut:true};
      const r=await inner.push(refspecs);
      return options.pushMode==='accepted-then-error'?{code:1,timedOut:false}:r;
    }};
  return {remote,counts};
}
function deps(overrides:Partial<DeviceBackupRunDeps>&{remotes:Map<string,ReturnType<typeof countedRemote>>}):DeviceBackupRunDeps{
  return {runner,store:new DeviceBackupManifestStore(appData),scratchRoot:join(appData,'device-backup','tmp'),roots:[{rootKey:'r1',name:'product',path:root}],
    withLease:async(_folder,work)=>work(),
    resolveRemote:async(item:DeviceBackupScanItem)=>{const r=overrides.remotes.get(item.repoRoot!);return r?r.remote:{skip:'NO_REMOTE'};},
    identity:async()=>WIP_FALLBACK_IDENTITY,seat:SEAT,profileId:null,deviceId:null,platform:process.platform,appBuild:null,...overrides};
}
function remoteRefs(bare:string){return git(bare,'for-each-ref','--format=%(refname) %(objectname)').split('\n').filter(Boolean);}
async function planFor(folders:{portId:string;name:string;folderPath:string}[]){
  const preview=await scanDeviceBackupPreview(runner,folders,{roots:[{rootKey:'r1',name:'product',path:root}]});
  return buildDeviceBackupPlan(preview,SEAT);
}

describe('기기 백업 1a: 숨은 ref push',()=>{
  test('branches and uncommitted work go to hidden refs; the work tree, index, HEAD and refs stay byte-identical',async()=>{
    const {repo,bare}=makeRepo(root,'alpha',{remote:true});
    git(repo,'checkout','-q','-b','feature');writeFileSync(join(repo,'f.txt'),'feature\n');git(repo,'add','f.txt');git(repo,'commit','-q','-m','feature');
    writeFileSync(join(repo,'README.md'),'unstaged change\n');
    writeFileSync(join(repo,'staged.txt'),'staged\n');git(repo,'add','staged.txt');
    writeFileSync(join(repo,'untracked.txt'),'untracked\n');
    writeFileSync(join(repo,'.env'),`GITHUB_TOKEN=${FAKE_TOKEN}\n`);// ignored: never read, never sent
    const hookMarker=join(root,'alpha-hook');
    for(const hook of ['pre-push','pre-commit','post-commit','post-index-change','reference-transaction'])
      writeFileSync(join(repo,'.git','hooks',hook),`#!/bin/sh\ntouch ${hookMarker}\nexit 1\n`,{mode:0o755});
    const remoteBranchesBefore=remoteRefs(bare!).filter(r=>r.startsWith('refs/heads/'));
    const before=repositoryFingerprint(repo);
    const remote=countedRemote(repo,`file://${bare}`);
    const project={portId:'alpha',name:'Alpha',folderPath:repo};
    const plan=await planFor([project]);
    const manifest=await runDeviceBackup(deps({remotes:new Map([[repo,remote]])}),{planHash:plan.planHash,projects:[{project,wip:true}]});
    expect(repositoryFingerprint(repo)).toEqual(before);
    expect(manifest.items[0]!.result).toEqual({status:'pushed',code:null,verifiedAt:expect.any(String)});
    expect(manifest.status).toBe('complete');
    const item=manifest.items[0]!;
    expect(item.result.status).toBe('pushed');
    const prefix=manifest.refPrefix;
    expect(prefix).toMatch(new RegExp(`^refs/agentstoz/backup/${SEAT}/\\d{8}T\\d{6}Z-[0-9a-f]{8}$`));
    const refs=remoteRefs(bare!);
    expect(refs.filter(r=>r.startsWith('refs/heads/'))).toEqual(remoteBranchesBefore);// no branch was created or moved
    expect(refs.some(r=>r.startsWith(`${prefix}/heads/feature `))).toBe(true);
    expect(refs.some(r=>r.startsWith(`${prefix}/heads/main `))).toBe(true);
    const wip=item.worktrees[0]!;
    expect(wip.wipRef).toBe(`${prefix}/wip/main`);
    const wipFiles=git(bare!,'ls-tree','-r','--name-only',wip.wip!).split('\n');
    expect(wipFiles).toEqual(expect.arrayContaining(['untracked.txt','staged.txt','f.txt','README.md']));
    expect(wipFiles).not.toContain('.env');
    expect(git(bare!,'show',`${wip.wip}:README.md`)).toBe('unstaged change');
    expect(git(bare!,'rev-parse',`${wip.wip}^2`)).toBe(wip.index!);
    expect(git(bare!,'ls-tree','-r','--name-only',wip.index!).split('\n')).toContain('staged.txt');
    expect(git(bare!,'show',`${wip.index}:README.md`)).toBe('hello');
    expect(await Bun.file(hookMarker).exists()).toBe(false);
    for(const spec of remote.counts.pushedRefspecs)expect(spec).toMatch(/^[0-9a-f]{40}:refs\/agentstoz\/backup\//);
    const stored=readFileSync(join(appData,'device-backup','manifests',`${manifest.backupId}.json`),'utf8');
    expect(stored).not.toContain(FAKE_TOKEN);expect(stored).not.toContain(root);
    expect(item.ignoredSecretNames).toEqual(['.env']);
    expect(readdirSync(join(appData,'device-backup','tmp')).length).toBe(0);
  });

  test('dated device restore points reuse unchanged Git objects and keep both versions after a change',async()=>{
    const {repo,bare}=makeRepo(root,'cumulative',{remote:true});
    const remote=countedRemote(repo,`file://${bare}`);
    const project={portId:'cumulative',name:'Cumulative',folderPath:repo};
    const d=deps({remotes:new Map([[repo,remote]])});
    const snapshotFile=join(repo,'notes.txt');
    writeFileSync(snapshotFile,'first version\n');
    const plan=await planFor([project]);
    const input={planHash:plan.planHash,projects:[{project,wip:true}]};
    const objects=()=>git(bare!,'cat-file','--batch-all-objects','--batch-check=%(objectname)').split('\n').sort();
    const at=(iso:string)=>runDeviceBackup({...d,now:()=>new Date(iso)},input);
    const first=await at('2026-12-18T03:00:00Z');
    const before=objects();
    const same=await at('2026-12-19T05:10:00Z');
    expect([first.status,same.status]).toEqual(['complete','complete']);
    expect(first.refPrefix).toContain('/seat-2/20261218T030000Z-');
    expect(same.refPrefix).toContain('/seat-2/20261219T051000Z-');
    expect(same.items[0]!.worktrees[0]!.wip).toBe(first.items[0]!.worktrees[0]!.wip);
    expect(objects()).toEqual(before);

    writeFileSync(snapshotFile,'second version\n');
    const changed=await at('2026-12-20T06:20:00Z');
    expect(changed.status).toBe('complete');
    expect(changed.items[0]!.worktrees[0]!.index).toBe(first.items[0]!.worktrees[0]!.index);
    expect(objects().length).toBeGreaterThan(before.length);
    expect(git(bare!,'show',`${first.refPrefix}/wip/main:notes.txt`)).toBe('first version');
    expect(git(bare!,'show',`${same.refPrefix}/wip/main:notes.txt`)).toBe('first version');
    expect(git(bare!,'show',`${changed.refPrefix}/wip/main:notes.txt`)).toBe('second version');
    expect(d.store.read(first.backupId)?.createdAt).toBe('2026-12-18T03:00:00.000Z');
    expect(d.store.read(changed.backupId)?.seat).toBe(SEAT);
  });

  test('a recorded legacy WIP can be explicitly retried without changing its refs',async()=>{
    const {repo,bare}=makeRepo(root,'legacy-cumulative',{remote:true});
    const pending=countedRemote(repo,`file://${bare}`,{pushMode:'lost'});
    let afterPush=false;
    pending.remote.push=async()=>{afterPush=true;return {code:null,timedOut:true};};
    const readRemote=pending.remote.lsRemote;
    pending.remote.lsRemote=async refs=>afterPush?null:readRemote(refs);
    const project={portId:'legacy-cumulative',name:'Legacy',folderPath:repo};
    writeFileSync(join(repo,'notes.txt'),'older backup data\n');
    const plan=await planFor([project]);
    const input={planHash:plan.planHash,projects:[{project,wip:true}]};
    const d=deps({remotes:new Map([[repo,pending]])});
    const first=await runDeviceBackup(d,input);
    const item=first.items[0]!,worktree=item.worktrees[0]!;
    expect(item.result.status).toBe('unknown');
    const legacy=await snapshotWorktree(runner,{worktreePath:repo,scratchDir:join(root,'legacy-scratch'),
      identity:WIP_FALLBACK_IDENTITY,legacy:{backupId:first.backupId,createdAt:first.createdAt}});
    if('skipped' in legacy)throw new Error(legacy.skipped);
    await d.store.recordItem(first.backupId,{...item,worktrees:[{...worktree,wip:legacy.wip,index:legacy.index}]});
    const local=countedRemote(repo,`file://${bare}`);
    const result=await runDeviceBackup({...d,resolveRemote:async()=>local.remote},
      {...input,backupId:first.backupId,retryUnknownItemKeys:[item.itemKey]});
    expect(result.status).toBe('complete');
    expect(git(bare!,'rev-parse',worktree.wipRef!)).toBe(legacy.wip);
  });

  test('a re-run is idempotent, and the same ref with a different SHA stops instead of overwriting',async()=>{
    const {repo,bare}=makeRepo(root,'beta',{remote:true});
    writeFileSync(join(repo,'wip.txt'),'w\n');
    const remote=countedRemote(repo,`file://${bare}`);
    const project={portId:'beta',name:'Beta',folderPath:repo};
    const plan=await planFor([project]);
    const d=deps({remotes:new Map([[repo,remote]])});
    const first=await runDeviceBackup(d,{planHash:plan.planHash,projects:[{project,wip:true}]});
    expect(first.items[0]!.result.status).toBe('pushed');
    const pushes=remote.counts.push;
    const again=await runDeviceBackup(d,{backupId:first.backupId,planHash:plan.planHash,projects:[{project,wip:true}]});
    expect(again.items).toHaveLength(1);
    expect(again.status).toBe('complete');
    expect(remote.counts.push).toBe(pushes);
    // Same refs, same SHAs straight through the push step: nothing is sent.
    const refs=new Map(first.items[0]!.branches.map(b=>[b.ref,b.sha] as [string,string]));
    const direct=countedRemote(repo,`file://${bare}`);
    expect(await pushBackupRefs(direct.remote,refs)).toMatchObject({status:'pushed',alreadyPresent:refs.size});
    expect(direct.counts.push).toBe(0);
    // Same ref, a different SHA: stop.
    git(repo,'commit','-q','--allow-empty','-m','moved');
    const moved=new Map([[first.items[0]!.branches[0]!.ref,git(repo,'rev-parse','HEAD')]]);
    const refsBefore=remoteRefs(bare!);
    expect(await pushBackupRefs(direct.remote,moved)).toMatchObject({status:'failed',code:'REF_CONFLICT'});
    expect(direct.counts.push).toBe(0);
    expect(remoteRefs(bare!)).toEqual(refsBefore);
  });

  test('a secret in uncommitted work blocks only that repository, and the report shows file names only',async()=>{
    const leaky=makeRepo(root,'leaky',{remote:true}),clean=makeRepo(root,'clean',{remote:true});
    writeFileSync(join(leaky.repo,'config.js'),`export const token = "${FAKE_TOKEN}";\n`);
    writeFileSync(join(clean.repo,'notes.txt'),'nothing secret\n');
    const leakyRemote=countedRemote(leaky.repo,`file://${leaky.bare}`),cleanRemote=countedRemote(clean.repo,`file://${clean.bare}`);
    const projects=[{portId:'leaky',name:'Leaky',folderPath:leaky.repo},{portId:'clean',name:'Clean',folderPath:clean.repo}];
    const plan=await planFor(projects);
    const logged:string[]=[];const original={log:console.log,error:console.error,warn:console.warn};
    console.log=console.error=console.warn=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};
    let manifest;
    try{manifest=await runDeviceBackup(deps({remotes:new Map([[leaky.repo,leakyRemote],[clean.repo,cleanRemote]])}),{planHash:plan.planHash,projects:projects.map(project=>({project,wip:true}))});}
    finally{Object.assign(console,original);}
    const leakyItem=manifest.items.find(i=>i.name==='Leaky')!,cleanItem=manifest.items.find(i=>i.name==='Clean')!;
    expect(leakyItem.result).toMatchObject({status:'failed',code:'SECRET_DETECTED'});
    expect(leakyItem.blockedFiles).toEqual([{path:'config.js',reason:'github-token'}]);
    expect(leakyRemote.counts.push).toBe(0);
    expect(remoteRefs(leaky.bare!).some(r=>r.includes('refs/agentstoz/'))).toBe(false);
    expect(cleanItem.result.status).toBe('pushed');
    expect(manifest.status).toBe('partial');
    const everything=JSON.stringify(manifest)+readFileSync(join(appData,'device-backup','manifests',`${manifest.backupId}.json`),'utf8')+logged.join('\n');
    expect(everything).not.toContain(FAKE_TOKEN);
  });

  test('an uncertain push gets exactly one ls-remote and is never sent again on its own',async()=>{
    const {repo,bare}=makeRepo(root,'gamma',{remote:true});
    const lost=countedRemote(repo,`file://${bare}`,{pushMode:'lost'});
    const project={portId:'gamma',name:'Gamma',folderPath:repo};
    const plan=await planFor([project]);
    const remotes=new Map([[repo,lost]]);
    const first=await runDeviceBackup(deps({remotes}),{planHash:plan.planHash,projects:[{project,wip:true}]});
    expect(first.items[0]!.result).toMatchObject({status:'unknown',code:'PUSH_OUTCOME_UNKNOWN'});
    expect(lost.counts.push).toBe(1);
    expect(lost.counts.lsRemote).toBe(2);// one before (conflict check), exactly one after the uncertain push
    expect(first.status).toBe('partial');
    // Re-running the backup does not resend it.
    const rerun=await runDeviceBackup(deps({remotes}),{backupId:first.backupId,planHash:plan.planHash,projects:[{project,wip:true}]});
    expect(lost.counts.push).toBe(1);
    expect(rerun.items[0]!.result.status).toBe('unknown');
    // Only the person's per-item resend sends it, to the same refs with the same SHAs.
    const real=countedRemote(repo,`file://${bare}`);
    const resent=await runDeviceBackup(deps({remotes:new Map([[repo,real]])}),{backupId:first.backupId,planHash:plan.planHash,projects:[{project,wip:true}],retryUnknownItemKeys:[first.items[0]!.itemKey]});
    expect(real.counts.push).toBe(1);
    expect(resent.items[0]!.result.status).toBe('pushed');
    expect(resent.status).toBe('complete');
  });

  test('a push that errors after the server took it is settled by the one read, not resent',async()=>{
    const {repo,bare}=makeRepo(root,'delta',{remote:true});
    const odd=countedRemote(repo,`file://${bare}`,{pushMode:'accepted-then-error'});
    const refs=new Map([[`${deviceBackupRefPrefix(SEAT,'2026-12-06T00:00:00Z','12345678-1234-1234-1234-123456789abc')}/heads/main`,git(repo,'rev-parse','HEAD')]]);
    expect(await pushBackupRefs(odd.remote,refs)).toMatchObject({status:'pushed'});
    expect(odd.counts).toMatchObject({push:1,lsRemote:2});
  });

  test('a remote that refuses the push is a settled failure, not sent again',async()=>{
    const {repo,bare}=makeRepo(root,'refused',{remote:true});
    // The remote's own server-side rule (on GitHub: a ruleset) — not ours to bypass.
    writeFileSync(join(bare!,'hooks','pre-receive'),'#!/bin/sh\nexit 1\n',{mode:0o755});
    const remote=countedRemote(repo,`file://${bare}`);
    const refs=new Map([[`${deviceBackupRefPrefix(SEAT,'2026-12-06T00:00:00Z','abcdabcd-1234-1234-1234-123456789abc')}/heads/main`,git(repo,'rev-parse','HEAD')]]);
    expect(await pushBackupRefs(remote.remote,refs)).toMatchObject({status:'failed',code:'PUSH_REJECTED'});
    expect(remote.counts).toMatchObject({push:1,lsRemote:2});
  });

  test('a busy workspace lock skips that project and the backup is partial; the lock is not taken over',async()=>{
    const busy=makeRepo(root,'busy',{remote:true}),free=makeRepo(root,'free',{remote:true});
    const projects=[{portId:'busy',name:'Busy',folderPath:busy.repo},{portId:'free',name:'Free',folderPath:free.repo}];
    const plan=await planFor(projects);
    const busyRemote=countedRemote(busy.repo,`file://${busy.bare}`);
    const manifest=await runDeviceBackup(deps({remotes:new Map([[busy.repo,busyRemote],[free.repo,countedRemote(free.repo,`file://${free.bare}`)]]),
      withLease:async(folder,work)=>{if(folder===busy.repo)throw Object.assign(new Error('busy'),{code:'WORKSPACE_LEASE_BUSY'});return work();}}),
      {planHash:plan.planHash,projects:projects.map(project=>({project,wip:true}))});
    expect(manifest.items.find(i=>i.name==='Busy')!.result).toMatchObject({status:'skipped',code:'LOCK_BUSY'});
    expect(manifest.items.find(i=>i.name==='Free')!.result.status).toBe('pushed');
    expect(manifest.status).toBe('partial');
    expect(busyRemote.counts.lsRemote+busyRemote.counts.push).toBe(0);
  });

  test('a URL rewrite added after the plan stops that project at run time; nothing is read or sent',async()=>{
    const {repo,bare}=makeRepo(root,'rewritten',{remote:true});
    const project={portId:'rewritten',name:'Rewritten',folderPath:repo};
    const plan=await planFor([project]);
    expect(plan.items[0]!.action).toBe('backup');
    git(repo,'config','url.file:///elsewhere/.insteadOf',`file://${bare}`);
    const remote=countedRemote(repo,`file://${bare}`);
    const manifest=await runDeviceBackup(deps({remotes:new Map([[repo,remote]])}),{planHash:plan.planHash,projects:[{project,wip:true}]});
    expect(manifest.items[0]!.result).toMatchObject({status:'skipped',code:'REMOTE_UNSAFE_CONFIG'});
    expect(remote.counts.lsRemote+remote.counts.push).toBe(0);
    expect(remoteRefs(bare!).filter(r=>r.startsWith('refs/agentstoz/'))).toEqual([]);
  });

  test('public repositories get no uncommitted work; a file over 95MB skips the snapshot',async()=>{
    const pub=makeRepo(root,'public',{remote:true}),big=makeRepo(root,'big',{remote:true});
    writeFileSync(join(pub.repo,'draft.txt'),'draft\n');
    writeFileSync(join(big.repo,'small.txt'),'s\n');writeFileSync(join(big.repo,'huge.bin'),'');truncateSync(join(big.repo,'huge.bin'),96*1024*1024);
    const projects=[{portId:'public',name:'Public',folderPath:pub.repo},{portId:'big',name:'Big',folderPath:big.repo}];
    const plan=await planFor(projects);
    const manifest=await runDeviceBackup(deps({remotes:new Map([[pub.repo,countedRemote(pub.repo,`file://${pub.bare}`,{visibility:'PUBLIC',repoKey:'file:public-remote'})],[big.repo,countedRemote(big.repo,`file://${big.bare}`)]])}),
      {planHash:plan.planHash,projects:projects.map(project=>({project,wip:true}))});
    const pubItem=manifest.items.find(i=>i.name==='Public')!,bigItem=manifest.items.find(i=>i.name==='Big')!;
    expect(pubItem.result.status).toBe('pushed');
    expect(pubItem.wip).toEqual({included:false,skipped:'PUBLIC_REPOSITORY'});
    expect(remoteRefs(pub.bare!).some(r=>r.includes('/wip/'))).toBe(false);
    expect(bigItem.worktrees[0]!.wipSkipped).toBe('WIP_FILE_TOO_LARGE');
    expect(bigItem.result.status).toBe('pushed');
  });

  test('outgoing objects over the size cap block the push; an unborn repository and a detached worktree are carried',async()=>{
    const {repo}=makeRepo(root,'sized');
    const head=git(repo,'rev-parse','HEAD');
    expect(await scanOutgoingObjects(runner,repo,[head],{fileLimitBytes:3})).toMatchObject({ok:false,code:'OBJECT_TOO_LARGE'});
    expect(await scanOutgoingObjects(runner,repo,[head])).toMatchObject({ok:true});

    const fresh=join(root,'fresh');git(root,'init','-q','fresh');writeFileSync(join(fresh,'a.txt'),'a\n');
    const freshBare=join(root,'fresh-remote.git');git(root,'init','--bare','-q',freshBare);git(fresh,'remote','add','origin',`file://${freshBare}`);
    const {repo:det,bare:detBare}=makeRepo(root,'det',{remote:true});
    const linked=join(root,'det-linked');git(det,'worktree','add','-q','--detach',linked,'HEAD');
    const projects=[{portId:'fresh',name:'Fresh',folderPath:fresh},{portId:'det',name:'Det',folderPath:det}];
    const plan=await planFor(projects);
    const manifest=await runDeviceBackup(deps({remotes:new Map([[fresh,countedRemote(fresh,`file://${freshBare}`)],[det,countedRemote(det,`file://${detBare}`)]])}),
      {planHash:plan.planHash,projects:projects.map(project=>({project,wip:true}))});
    const freshItem=manifest.items.find(i=>i.name==='Fresh')!;
    expect(freshItem.result.status).toBe('pushed');
    expect(freshItem.branches).toEqual([]);
    const freshWip=freshItem.worktrees[0]!.wip!;
    expect(git(freshBare,'rev-list','--parents','-n','1',freshWip).split(' ')).toHaveLength(2);// only the index commit as parent
    const detItem=manifest.items.find(i=>i.name==='Det')!;
    const detached=detItem.worktrees.find(w=>w.detachedRef)!;
    expect(remoteRefs(detBare!).some(r=>r.startsWith(`${detached.detachedRef} `))).toBe(true);
  });

  test('the snapshot is deterministic for one backup and touches nothing but the object store',async()=>{
    const {repo}=makeRepo(root,'det-snap');
    writeFileSync(join(repo,'x.txt'),'x\n');writeFileSync(join(repo,'README.md'),'y\n');
    const before=repositoryFingerprint(repo);
    const input={worktreePath:repo,scratchDir:join(root,'snap-scratch'),identity:WIP_FALLBACK_IDENTITY};
    const a=await snapshotWorktree(runner,input),b=await snapshotWorktree(runner,input);
    expect(a).toEqual(b);
    expect('wip' in a).toBe(true);
    expect(repositoryFingerprint(repo)).toEqual(before);
    expect(await snapshotWorktree(runner,{...input,lfs:true})).toEqual({skipped:'WIP_LFS'});
    expect(await snapshotWorktree(runner,{...input,filters:true})).toEqual({skipped:'WIP_FILTERS'});
  });
});

describe('기기 백업 push 인자 검사',()=>{
  const sha='a'.repeat(40),ref='refs/agentstoz/backup/seat-2/20261206T000000Z-12345678/heads/main';
  test('only hidden refs, no force, no deletion, no credentials in the URL',()=>{
    expect(()=>assertSafeBackupPushArgs(['push','--porcelain','--no-verify','https://github.com/o/r.git',`${sha}:${ref}`])).not.toThrow();
    expect(()=>assertSafeBackupPushArgs(['push','--porcelain','--no-verify','file:///tmp/x.git',`${sha}:${ref}`])).not.toThrow();
    for(const args of [
      ['push','--porcelain','--no-verify','https://github.com/o/r.git',`+${sha}:${ref}`],
      ['push','--porcelain','--no-verify','--force','https://github.com/o/r.git',`${sha}:${ref}`],
      ['push','--porcelain','--no-verify','https://github.com/o/r.git',`:${ref}`],
      ['push','--porcelain','--no-verify','https://github.com/o/r.git',`${sha}:refs/heads/main`],
      ['push','--porcelain','--no-verify','https://github.com/o/r.git',`${sha}:refs/agentstoz/backup/../heads/main`],
      ['push','--porcelain','--no-verify',`https://x:${FAKE_TOKEN}@github.com/o/r.git`,`${sha}:${ref}`],
      ['push','--porcelain','--no-verify','https://github.com/o/r.git','--all'],
      ['push','--porcelain','https://github.com/o/r.git',`${sha}:${ref}`],
      ['push','--porcelain','--no-verify','https://github.com/o/r.git',`main:${ref}`],
    ])expect(()=>assertSafeBackupPushArgs(args)).toThrow();
  });
  test('the ref prefix names the seat, the UTC time and the backup',()=>{
    expect(deviceBackupRefPrefix('seat-2','2026-12-06T09:08:07.123Z','abcdef12-0000-0000-0000-000000000000')).toBe('refs/agentstoz/backup/seat-2/20261206T090807Z-abcdef12');
    expect(()=>deviceBackupRefPrefix('Seat 2','2026-12-06T00:00:00Z','abcdef12-0000-0000-0000-000000000000')).toThrow();
  });
});

describe('기기 백업 리뷰 회귀 (FB)',()=>{
  test('a linked worktree whose uncommitted work was left out is reported even when another worktree was carried (FB-1)',async()=>{
    const {repo,bare}=makeRepo(root,'mixed',{remote:true});
    git(repo,'branch','side');const linked=join(root,'mixed-side');git(repo,'worktree','add','-q',linked,'side');
    writeFileSync(join(repo,'small.txt'),'s\n');
    writeFileSync(join(linked,'huge.bin'),'');truncateSync(join(linked,'huge.bin'),96*1024*1024);
    const project={portId:'mixed',name:'Mixed',folderPath:repo};
    const plan=await planFor([project]);
    const manifest=await runDeviceBackup(deps({remotes:new Map([[repo,countedRemote(repo,`file://${bare}`)]])}),{planHash:plan.planHash,projects:[{project,wip:true}]});
    const item=manifest.items[0]!;
    expect(item.result.status).toBe('pushed');
    expect(item.worktrees.find(w=>w.key!=='main')!.wipSkipped).toBe('WIP_FILE_TOO_LARGE');
    expect(item.wip).toEqual({included:true,skipped:'WIP_FILE_TOO_LARGE'});
  });

  test('resending the chosen unknown item does not re-run a skipped one; a plain resume does (FB-2)',async()=>{
    const ua=makeRepo(root,'ua',{remote:true}),ub=makeRepo(root,'ub',{remote:true});
    const projects=[{portId:'ua',name:'UA',folderPath:ua.repo},{portId:'ub',name:'UB',folderPath:ub.repo}];
    const plan=await planFor(projects);
    const ubRemote=countedRemote(ub.repo,`file://${ub.bare}`);
    let busy=true;
    const d=(uaRemote:ReturnType<typeof countedRemote>)=>deps({remotes:new Map([[ua.repo,uaRemote],[ub.repo,ubRemote]]),
      withLease:async(folder,work)=>{if(busy&&folder===ub.repo)throw Object.assign(new Error('busy'),{code:'WORKSPACE_LEASE_BUSY'});return work();}});
    const entries=projects.map(project=>({project,wip:true}));
    const first=await runDeviceBackup(d(countedRemote(ua.repo,`file://${ua.bare}`,{pushMode:'lost'})),{planHash:plan.planHash,projects:entries});
    const uaKey=first.items.find(i=>i.name==='UA')!.itemKey;
    expect(first.items.find(i=>i.name==='UA')!.result.status).toBe('unknown');
    expect(first.items.find(i=>i.name==='UB')!.result).toMatchObject({status:'skipped',code:'LOCK_BUSY'});
    busy=false;
    const uaReal=countedRemote(ua.repo,`file://${ua.bare}`);
    const chosen=await runDeviceBackup(d(uaReal),{backupId:first.backupId,planHash:plan.planHash,projects:entries,retryUnknownItemKeys:[uaKey]});
    expect(uaReal.counts.push).toBe(1);
    expect(ubRemote.counts.push+ubRemote.counts.lsRemote).toBe(0);// 「고른 항목만」: the skipped project was not touched
    expect(chosen.items.find(i=>i.name==='UB')!.result).toMatchObject({status:'skipped',code:'LOCK_BUSY'});
    expect(chosen.items.find(i=>i.name==='UA')!.result.status).toBe('pushed');
    // 「이어서 실행」 carries the skipped project.
    const resumed=await runDeviceBackup(d(uaReal),{backupId:first.backupId,planHash:plan.planHash,projects:entries});
    expect(ubRemote.counts.push).toBe(1);expect(uaReal.counts.push).toBe(1);
    expect(resumed.status).toBe('complete');
  });

  test('a push cut off by an app quit resumes as unknown and is not sent again on its own (FB-3)',async()=>{
    const {repo,bare}=makeRepo(root,'quit',{remote:true});
    const project={portId:'quit',name:'Quit',folderPath:repo};
    const plan=await planFor([project]);
    const backupId=randomUUID(),file=join(appData,'device-backup','manifests',`${backupId}.json`);
    let onDisk:string|null=null;
    const inner=fileBackupRemote(runner,repo,`file://${bare}`,'file:test');
    // The moment git starts sending: keep what is on disk (the app dies here), and nothing reaches the remote.
    const dying:DeviceBackupRemote={...inner,async push(){onDisk=readFileSync(file,'utf8');return {code:null,timedOut:true};}};
    await runDeviceBackup(deps({remotes:new Map(),resolveRemote:async()=>dying}),{newBackupId:backupId,planHash:plan.planHash,projects:[{project,wip:true}]});
    expect(onDisk).not.toBeNull();
    writeFileSync(file,onDisk!);// the state the quit left behind
    const left=JSON.parse(onDisk!) as {status:string;items:{result:{status:string;code:string}}[]};
    expect(left.status).toBe('running');
    expect(left.items.map(i=>i.result)).toEqual([expect.objectContaining({status:'unknown',code:'PUSH_IN_FLIGHT'})]);
    const real=countedRemote(repo,`file://${bare}`);
    const resumed=await runDeviceBackup(deps({remotes:new Map([[repo,real]])}),{backupId,planHash:plan.planHash,projects:[{project,wip:true}]});
    expect(real.counts.push).toBe(0);
    expect(resumed.items[0]!.result.status).toBe('unknown');
    // The person's per-item choice sends the same refs and SHAs.
    const resent=await runDeviceBackup(deps({remotes:new Map([[repo,real]])}),{backupId,planHash:plan.planHash,projects:[{project,wip:true}],retryUnknownItemKeys:[resumed.items[0]!.itemKey]});
    expect(real.counts.push).toBe(1);
    expect(resent.items[0]!.result.status).toBe('pushed');
  });

  test('a public repository gets only branches the remote already has; local-only commits are withheld and named (FB-5)',async()=>{
    const pub=makeRepo(root,'pubbranch',{remote:true});
    git(pub.repo,'checkout','-q','-b','wip/client-x');writeFileSync(join(pub.repo,'x.txt'),'unreleased\n');git(pub.repo,'add','x.txt');git(pub.repo,'commit','-q','-m','unreleased');
    const unreleased=git(pub.repo,'rev-parse','HEAD');git(pub.repo,'checkout','-q','main');
    // Every branch local-only: nothing may go, and that is not "nothing to back up".
    const lone=makeRepo(root,'pubalone');const loneBare=join(root,'pubalone-remote.git');git(root,'init','--bare','-q',loneBare);git(lone.repo,'remote','add','origin',`file://${loneBare}`);
    // Tracked, but the backup goes to another repository than the one origin fetches: its tracking refs prove nothing.
    const mirror=makeRepo(root,'pubmirror',{remote:true});const mirrorTarget=join(root,'pubmirror-public.git');git(root,'init','--bare','-q',mirrorTarget);
    const projects=[{portId:'pubbranch',name:'PubBranch',folderPath:pub.repo},{portId:'pubalone',name:'PubAlone',folderPath:lone.repo},{portId:'pubmirror',name:'PubMirror',folderPath:mirror.repo}];
    const plan=await planFor(projects);
    const pubRemote=countedRemote(pub.repo,`file://${pub.bare}`,{visibility:'PUBLIC',repoKey:'file:pubbranch-remote'}),loneRemote=countedRemote(lone.repo,`file://${loneBare}`,{visibility:'PUBLIC',repoKey:'file:pubalone-remote'});
    const mirrorRemote=countedRemote(mirror.repo,`file://${mirrorTarget}`,{visibility:'PUBLIC',repoKey:'file:pubmirror-public'});
    const manifest=await runDeviceBackup(deps({remotes:new Map([[pub.repo,pubRemote],[lone.repo,loneRemote],[mirror.repo,mirrorRemote]])}),{planHash:plan.planHash,projects:projects.map(project=>({project,wip:true}))});
    const pubItem=manifest.items.find(i=>i.name==='PubBranch')!,loneItem=manifest.items.find(i=>i.name==='PubAlone')!;
    expect(manifest.items.find(i=>i.name==='PubMirror')!.result).toMatchObject({status:'skipped',code:'PUBLIC_BRANCHES_WITHHELD'});
    expect(mirrorRemote.counts.push).toBe(0);
    expect(pubItem.result.status).toBe('pushed');
    expect(pubItem.publicWithheld).toBe(1);
    expect(pubItem.branches.map(b=>b.name)).toEqual(['main']);
    expect(pubRemote.counts.pushedRefspecs.some(s=>s.startsWith(unreleased))).toBe(false);
    expect(remoteRefs(pub.bare!).some(r=>r.startsWith(unreleased))).toBe(false);
    expect(loneItem.result).toMatchObject({status:'skipped',code:'PUBLIC_BRANCHES_WITHHELD'});
    expect(loneRemote.counts.push).toBe(0);
    expect(manifest.status).toBe('partial');
    expect(manifest.checklist.some(line=>line.includes('공개 저장소')&&line.includes('PubBranch')&&line.includes('PubAlone'))).toBe(true);
  });

  test('a repository with a content filter: the run does not run the filter either (FB-6)',async()=>{
    const {repo,bare}=makeRepo(root,'filtered',{remote:true});
    writeFileSync(join(repo,'.gitattributes'),'*.txt filter=x\n');writeFileSync(join(repo,'a.txt'),'a\n');
    git(repo,'add','-A');git(repo,'commit','-q','-m','attributes');git(repo,'push','-q','origin','main');
    const marker=join(root,'filter-ran');
    git(repo,'config','filter.x.clean',`touch ${marker}; cat`);
    const later=new Date(Date.now()+120_000);utimesSync(join(repo,'a.txt'),later,later);// stat-dirty, same content
    const project={portId:'filtered',name:'Filtered',folderPath:repo};
    const plan=await planFor([project]);
    expect(existsSync(marker)).toBe(false);
    const manifest=await runDeviceBackup(deps({remotes:new Map([[repo,countedRemote(repo,`file://${bare}`)]])}),{planHash:plan.planHash,projects:[{project,wip:plan.items[0]!.wip}]});
    expect(existsSync(marker)).toBe(false);
    expect(manifest.items[0]!.result.status).toBe('pushed');
  });

  test('a remote that cannot be read before the push is a settled failure: nothing was sent (FB-8)',async()=>{
    const {repo,bare}=makeRepo(root,'unreadable',{remote:true});
    const counted=countedRemote(repo,`file://${bare}`);
    const refs=new Map([[`${deviceBackupRefPrefix(SEAT,'2026-12-06T00:00:00Z','fb8fb8fb-1234-1234-1234-123456789abc')}/heads/main`,git(repo,'rev-parse','HEAD')]]);
    for(const lsRemote of [async()=>null,async()=>{throw new Error('account check failed');}]){
      expect(await pushBackupRefs({...counted.remote,lsRemote},refs)).toEqual({status:'failed',code:'REMOTE_UNREADABLE',verifiedAt:null});
    }
    expect(counted.counts.push).toBe(0);
  });

  test('the checklist names projects that were not carried or whose lists were cut short (FB-1·FB-10)',()=>{
    const base=(name:string,extra:Partial<DeviceBackupManifestItem>):DeviceBackupManifestItem=>({itemKey:name.padEnd(64,'0'),name,memoryId:null,rootKey:null,relPath:null,repoKey:null,visibility:null,repositoryId:null,
      defaultBranch:null,currentBranch:null,branches:[],worktrees:[],wip:{included:false,skipped:null},ignoredSecretNames:[],lfs:false,submodules:[],filters:false,
      memory:{tracking:'absent'},identity:null,authorWarning:null,blockedFiles:[],result:{status:'pushed',code:null,verifiedAt:null},truncated:false,...extra});
    const lines=deviceBackupChecklist([
      base('Carried',{}),base('NoRemote',{result:{status:'skipped',code:'NO_REMOTE',verifiedAt:null}}),
      base('Twin',{result:{status:'skipped',code:'DUPLICATE',verifiedAt:null}}),base('Broken',{result:{status:'failed',code:'SCAN_FAILED',verifiedAt:null}}),
      base('Long',{truncated:true}),
    ]);
    const notCarried=lines.find(line=>line.includes('NoRemote'))!;
    expect(notCarried).toContain('Broken');expect(notCarried).not.toContain('Twin');expect(notCarried).not.toContain('Carried');
    expect(lines.some(line=>line.includes('Long')&&!line.includes('NoRemote'))).toBe(true);
  });
});

describe('GitHub remotes wait for the design §8 step-0 measurement (integration review F2)',()=>{
  test('the plan skips a GitHub remote, and a run skips it again without asking for its account or sending anything',async()=>{
    // Flip only together with the measurement recorded in docs/claude/project-lifecycle.md.
    expect(DEVICE_BACKUP_GITHUB_REFS_MEASURED).toBe(false);
    const {repo}=makeRepo(root,'hub');
    git(repo,'remote','add','origin','https://github.com/example/hub.git');
    const project={portId:'hub',name:'Hub',folderPath:repo};
    const plan=await planFor([project]);
    expect(plan.items).toEqual([expect.objectContaining({portId:'hub',action:'skip',reason:'GITHUB_REFS_UNMEASURED',wip:false})]);
    // Even a run handed the project directly (an older plan, a changed remote) stops before the account is looked up.
    const before=repositoryFingerprint(repo);
    let asked=0;
    const manifest=await runDeviceBackup({...deps({remotes:new Map()}),resolveRemote:async()=>{asked++;return {skip:'NO_REMOTE'};}},
      {planHash:plan.planHash,projects:[{project,wip:true}]});
    expect(asked).toBe(0);
    expect(manifest.items[0]!.result).toMatchObject({status:'skipped',code:'GITHUB_REFS_UNMEASURED'});
    expect(manifest.status).not.toBe('complete');
    expect(deviceBackupChecklist(manifest.items).some(line=>line.includes('Hub'))).toBe(true);
    expect(repositoryFingerprint(repo)).toEqual(before);
  });
  test('a local (file://) remote is still planned for backup',async()=>{
    const {repo}=makeRepo(root,'localonly',{remote:true});
    const plan=await planFor([{portId:'localonly',name:'Local',folderPath:repo}]);
    expect(plan.items).toEqual([expect.objectContaining({portId:'localonly',action:'backup',reason:null})]);
  });
});
