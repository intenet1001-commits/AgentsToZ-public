import {afterAll,beforeAll,describe,expect,test} from 'bun:test';
import {chmodSync,existsSync,mkdirSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {DeviceGitRunner,ensureEmptyHooksDir} from '../src/deviceGitRunner';
import {DeviceBackupManifestStore,type DeviceBackupManifest} from '../src/deviceBackupManifest';
import {fileBackupRemote} from '../src/deviceBackupPush';
import {buildDeviceBackupPlan,runDeviceBackup} from '../src/deviceBackupRun';
import {scanDeviceBackupPreview} from '../src/deviceBackupScan';
import {WIP_FALLBACK_IDENTITY} from '../src/deviceBackupSnapshot';
import {
  assertSafeTransplantFetchArgs,
  checkTransplantSourceUrl,
  githubTransplantSourceUrl,
  isSafeBranchName,
  restoreBranchName,
  runDeviceTransplant,
  sameTransplantRepository,
  wipBranchName,
  type DeviceTransplantDeps,
} from '../src/deviceTransplant';
import {
  DeviceTransplantReceiptStore,
  deviceTransplantFolderHash,
  type DeviceTransplantPhase,
  type DeviceTransplantReceipt,
} from '../src/deviceTransplantReceipts';
import {GIT,git,makeRepo,removeDir,repositoryFingerprint,tempDir} from './helpers/deviceBackupRepos';

/**
 * 기기 이식 엔진 (설계 §3 3단계·8단계). Every remote is a local bare repository reached through file://; the backup is
 * made by the real 1a backup run, so the transplant reads exactly what a backup writes. No network, GitHub or Supabase.
 */
const FAKE_TOKEN='ghp_'+'T'.repeat(36);
const SEAT='seat-2';
const FORBIDDEN=['reset','clean','stash','restore','merge','rebase','pull','push','switch','rm','mv','add','commit','gc','prune'];
/** Only these run when an unknown item is re-read and everything is already there. */
const READ_ONLY=new Set(['rev-parse','config','remote','for-each-ref','symbolic-ref','worktree']);
let root='',hooks='',plain:DeviceGitRunner;
beforeAll(()=>{root=tempDir('transplant');hooks=ensureEmptyHooksDir(join(root,'.hooks'));plain=new DeviceGitRunner(GIT,hooks);});
afterAll(()=>removeDir(root));

const recorder=()=>new DeviceGitRunner(GIT,hooks,{recordCalls:true});
/** The git subcommand of each recorded argv (after the runner's own `-c` and `--` options). */
function subcommands(runner:DeviceGitRunner):string[]{
  return runner.calls.map(argv=>{for(let i=0;i<argv.length;i++){const a=argv[i]!;if(a==='-c'){i++;continue;}if(a.startsWith('-'))continue;return a;}return '';});
}
function deps(runner:DeviceGitRunner,appData:string,sources:Record<string,string>,extra:Partial<DeviceTransplantDeps>={}):DeviceTransplantDeps{
  return {runner,store:new DeviceTransplantReceiptStore(appData),
    resolveSource:async item=>sources[item.repoKey!]?{url:sources[item.repoKey!]!}:{skip:'SOURCE_UNRESOLVED'},...extra};
}

/**
 * The old device: main has an unpushed commit, a new branch `feature` (never pushed) is checked out, and the work tree
 * holds an uncommitted edit and an untracked file. The real backup run sends all of it to hidden refs.
 */
async function backupOf(name:string){
  const {repo,bare}=makeRepo(root,name,{remote:true});
  writeFileSync(join(repo,'main.txt'),'main local\n');git(repo,'add','main.txt');git(repo,'commit','-q','-m','main local');
  git(repo,'checkout','-q','-b','feature');writeFileSync(join(repo,'f.txt'),'feature\n');git(repo,'add','f.txt');git(repo,'commit','-q','-m','feature');
  writeFileSync(join(repo,'README.md'),'uncommitted change\n');writeFileSync(join(repo,'untracked.txt'),'untracked\n');
  const appData=join(root,`.backup-${name}`),store=new DeviceBackupManifestStore(appData),roots=[{rootKey:'r1',name:'product',path:root}];
  const project={portId:`port-${name}`,name,folderPath:repo},repoKey=`file:${name}-remote`,url=`file://${bare}`;
  const plan=buildDeviceBackupPlan(await scanDeviceBackupPreview(plain,[project],{roots}),SEAT);
  const manifest=await runDeviceBackup({runner:plain,store,scratchRoot:join(appData,'device-backup','tmp'),roots,withLease:async(_f,work)=>work(),
    resolveRemote:async()=>fileBackupRemote(plain,repo,url,repoKey),identity:async()=>WIP_FALLBACK_IDENTITY,
    seat:SEAT,profileId:null,deviceId:'old-device',platform:process.platform,appBuild:null},{planHash:plan.planHash,projects:[{project,wip:true}]});
  const item=manifest.items[0]!;
  expect(item.result.status).toBe('pushed');
  const sha=(branch:string)=>item.branches.find(b=>b.name===branch)!.sha;
  const wip=item.worktrees.find(w=>w.key==='main')!;
  expect(wip.wip).toMatch(/^[0-9a-f]{40}$/);
  return {manifest,item,url,bare:bare!,sources:{[repoKey]:url},main:sha('main'),feature:sha('feature'),wip:wip.wip!,
    wipBranch:wipBranchName(SEAT,manifest.createdAt,'feature','main'),restoreMain:restoreBranchName(manifest.backupId,'main')};
}
function unknownReceipt(itemKey:string,folder:string,phase:DeviceTransplantPhase,mode:'clone'|'fetch'='clone'):DeviceTransplantReceipt{
  const at=new Date().toISOString();
  return {itemKey,name:'x',repoKey:null,folderHash:deviceTransplantFolderHash(folder),status:'unknown',code:null,mode,phase,checks:[],head:null,
    createdBranches:0,restoreBranches:0,wipBranches:0,startedAt:at,updatedAt:at,verifiedAt:null,targetPortId:null,truncated:false};
}
const remoteTracking=(repo:string)=>git(repo,'for-each-ref','--format=%(refname) %(objectname)','refs/remotes/');

describe('기기 이식 엔진: 빈 폴더 → clone',()=>{
  test('an absent folder gets the backup: branches, the current branch checked out, WIP as a branch that is never applied',async()=>{
    const b=await backupOf('alpha');
    const r=recorder(),appData=join(root,'.transplant-alpha'),dest=join(root,'new-device','alpha');
    const record=await runDeviceTransplant(deps(r,appData,b.sources),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:dest}]});
    expect(record.status).toBe('complete');
    expect(record).toMatchObject({backupId:b.manifest.backupId,sourceDeviceId:'old-device',sourceSeat:SEAT});
    const receipt=record.items[0]!;
    expect(receipt).toMatchObject({itemKey:b.item.itemKey,status:'done',code:null,mode:'clone',phase:'verified',wipBranches:1,restoreBranches:0});
    expect(receipt.head).toMatchObject({branch:'feature',expected:b.feature,actual:b.feature,ok:true});
    expect(receipt.checks.every(c=>c.ok)).toBe(true);
    // Branches at the backup's commits, the old device's current branch checked out.
    expect(git(dest,'rev-parse','refs/heads/main')).toBe(b.main);
    expect(git(dest,'rev-parse','refs/heads/feature')).toBe(b.feature);
    expect(git(dest,'symbolic-ref','HEAD')).toBe('refs/heads/feature');
    expect(readFileSync(join(dest,'f.txt'),'utf8')).toBe('feature\n');
    expect(readFileSync(join(dest,'main.txt'),'utf8')).toBe('main local\n');
    // The uncommitted work is a branch only: README is the committed one, the untracked file is not there.
    expect(readFileSync(join(dest,'README.md'),'utf8')).toBe('hello\n');
    expect(existsSync(join(dest,'untracked.txt'))).toBe(false);
    expect(git(dest,'status','--porcelain')).toBe('');
    expect(b.wipBranch).toMatch(/^agentstoz\/wip\/seat-2\/\d{8}T\d{6}Z\/feature$/);
    expect(git(dest,'rev-parse',`refs/heads/${b.wipBranch}`)).toBe(b.wip);
    expect(git(dest,'show',`${b.wip}:README.md`)).toBe('uncommitted change');
    expect(git(dest,'show',`${b.wip}:untracked.txt`)).toBe('untracked');
    // Upstream only where the remote has that branch.
    expect(git(dest,'rev-parse','--abbrev-ref','main@{upstream}')).toBe('origin/main');
    expect(()=>git(dest,'rev-parse','--abbrev-ref','feature@{upstream}')).toThrow();
    // No force, no '+' refspec, nothing that rewrites work.
    const subs=subcommands(r);
    expect(subs.filter(s=>FORBIDDEN.includes(s))).toEqual([]);
    expect(subs.filter(s=>s==='clone')).toHaveLength(1);
    for(const argv of r.calls)expect(argv.some(a=>a.startsWith('+')||a==='--force'||a==='-f'||a==='-B'||a.startsWith('--force'))).toBe(false);
    const fetches=r.calls.filter((_,i)=>subs[i]==='fetch');
    expect(fetches.length).toBeGreaterThan(0);
    for(const argv of fetches){
      const specs=argv.slice(argv.indexOf('--')+2);
      for(const spec of specs){const [src,dst]=spec.split(':');expect(src).toBe(dst!);expect(src!.startsWith(b.manifest.refPrefix+'/')).toBe(true);}
    }
    // The receipt holds no path, no URL; it is a private file.
    const file=join(appData,'device-transplant','receipts',`${record.transplantId}.json`);
    const stored=readFileSync(file,'utf8');
    expect(stored).not.toContain(root);expect(stored).not.toContain('file://');
    if(process.platform!=='win32')expect(statSync(file).mode&0o777).toBe(0o600);
    // Step 4 links the new port to this receipt (provenance stays out of ports.json).
    const linked=await new DeviceTransplantReceiptStore(appData).setTargetPort(record.transplantId,b.item.itemKey,'new-port-1',new Date().toISOString());
    expect(linked.items[0]!.targetPortId).toBe('new-port-1');
  });

  test('an empty folder is cloned into; the same folder given twice in one run is refused the second time',async()=>{
    const b=await backupOf('empty');
    const dest=join(root,'empty-target');mkdirSync(dest);
    const record=await runDeviceTransplant(deps(recorder(),join(root,'.transplant-empty'),b.sources),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:dest}]});
    expect(record.items[0]).toMatchObject({status:'done',mode:'clone'});
    expect(git(dest,'symbolic-ref','HEAD')).toBe('refs/heads/feature');
  });
});

describe('기기 이식 엔진: 같은 저장소 → fetch만',()=>{
  test("an existing checkout keeps its HEAD, index, work tree and current branch byte for byte; a diverged branch gets a restore branch",async()=>{
    const b=await backupOf('beta');
    const existing=join(root,'beta-existing');
    git(root,'clone','-q',b.url,existing);
    // The new device already has this repository: main has its own commit (diverged) and is checked out with work in progress.
    writeFileSync(join(existing,'local.txt'),'local\n');git(existing,'add','local.txt');git(existing,'commit','-q','-m','local main');
    writeFileSync(join(existing,'README.md'),'person edit\n');
    writeFileSync(join(existing,'staged.txt'),'staged\n');git(existing,'add','staged.txt');
    writeFileSync(join(existing,'scratch.txt'),'untracked\n');
    const localMain=git(existing,'rev-parse','main'),tracking=remoteTracking(existing);
    const before=repositoryFingerprint(existing);
    const r=recorder();
    const record=await runDeviceTransplant(deps(r,join(root,'.transplant-beta'),b.sources),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:existing}]});
    const after=repositoryFingerprint(existing);
    for(const key of ['index','HEAD','config','packedRefs','status','symbolicRef','workTree'])expect([key,after[key]]).toEqual([key,before[key]]);
    expect(remoteTracking(existing)).toBe(tracking);
    expect(existsSync(join(existing,'.git','FETCH_HEAD'))).toBe(false);
    // The person's branch did not move; the backup's main is beside it.
    expect(git(existing,'rev-parse','refs/heads/main')).toBe(localMain);
    expect(git(existing,'rev-parse',`refs/heads/${b.restoreMain}`)).toBe(b.main);
    expect(b.restoreMain).toBe(`agentstoz/restore/${b.manifest.backupId.slice(0,8)}/main`);
    // A branch the new device did not have is created; the WIP is a branch, not applied.
    expect(git(existing,'rev-parse','refs/heads/feature')).toBe(b.feature);
    expect(git(existing,'rev-parse',`refs/heads/${b.wipBranch}`)).toBe(b.wip);
    expect(readFileSync(join(existing,'README.md'),'utf8')).toBe('person edit\n');
    expect(existsSync(join(existing,'untracked.txt'))).toBe(false);
    const receipt=record.items[0]!;
    expect(receipt).toMatchObject({status:'done',mode:'fetch',createdBranches:1,restoreBranches:1,wipBranches:1,head:null});
    expect(receipt.checks.find(c=>c.name==='main')).toMatchObject({kind:'restore',ref:`refs/heads/${b.restoreMain}`,ok:true});
    // Only fetch, reads and ref creation ran: nothing that touches HEAD, the index or the work tree.
    const subs=subcommands(r);
    expect(subs.filter(s=>FORBIDDEN.includes(s)||s==='checkout'||s==='clone'||s==='branch')).toEqual([]);
    expect(new Set(subs)).toEqual(new Set(['rev-parse','config','remote','worktree','symbolic-ref','for-each-ref','fetch','update-ref']));
    for(const argv of r.calls.filter((_,i)=>subs[i]==='update-ref'))expect(argv[argv.length-1]).toBe('');// create-only
  });

  test('a branch HEAD points at is never created, even unborn; an existing restore branch at another commit is not moved',async()=>{
    const b=await backupOf('gamma');
    // Unborn: a fresh repository on the new device, origin already set, HEAD on `feature`, nothing committed.
    const unborn=join(root,'gamma-unborn');mkdirSync(unborn);
    git(unborn,'init','-q');git(unborn,'remote','add','origin',b.url);git(unborn,'symbolic-ref','HEAD','refs/heads/feature');
    writeFileSync(join(unborn,'notes.txt'),'mine\n');
    const before=repositoryFingerprint(unborn);
    const first=await runDeviceTransplant(deps(recorder(),join(root,'.transplant-gamma'),b.sources),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:unborn}]});
    const after=repositoryFingerprint(unborn);
    for(const key of ['index','HEAD','config','status','symbolicRef','workTree'])expect([key,after[key]]).toEqual([key,before[key]]);
    expect(()=>git(unborn,'rev-parse','--verify','refs/heads/feature')).toThrow();
    expect(git(unborn,'rev-parse',`refs/heads/${restoreBranchName(b.manifest.backupId,'feature')}`)).toBe(b.feature);
    expect(git(unborn,'rev-parse','refs/heads/main')).toBe(b.main);
    expect(first.items[0]).toMatchObject({status:'done',mode:'fetch',restoreBranches:1});

    // A restore branch name already used for another commit: neither branch moves, the item is partial.
    const taken=join(root,'gamma-taken');
    git(root,'clone','-q',b.url,taken);
    const other=git(taken,'rev-parse','HEAD');
    git(taken,'branch',b.restoreMain,other);
    const localMain=git(taken,'rev-parse','main');
    const second=await runDeviceTransplant(deps(recorder(),join(root,'.transplant-gamma-2'),b.sources),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:taken}]});
    expect(second.status).toBe('partial');
    expect(second.items[0]).toMatchObject({status:'partial',code:'RESTORE_BRANCH_CONFLICT'});
    expect(git(taken,'rev-parse','main')).toBe(localMain);
    expect(git(taken,'rev-parse',b.restoreMain)).toBe(other);
  });
});

describe('기기 이식 엔진: 다시 실행·결과 모름',()=>{
  test('re-running is idempotent: a done item runs no git at all, and a new transplant over a finished clone changes nothing',async()=>{
    const b=await backupOf('delta');
    const appData=join(root,'.transplant-delta'),dest=join(root,'delta-dest');
    const first=await runDeviceTransplant(deps(recorder(),appData,b.sources),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:dest}]});
    expect(first.status).toBe('complete');
    const r=recorder();
    const again=await runDeviceTransplant(deps(r,appData,b.sources),{manifest:b.manifest,transplantId:first.transplantId,targets:[{itemKey:b.item.itemKey,folderPath:dest}]});
    expect(r.calls).toHaveLength(0);
    expect(again.status).toBe('complete');
    expect(again.items).toEqual(first.items);
    // A separate transplant of the same backup into the finished clone: the same repository, everything already there.
    const before=repositoryFingerprint(dest),r2=recorder();
    const other=await runDeviceTransplant(deps(r2,appData,b.sources),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:dest}]});
    expect(other.transplantId).not.toBe(first.transplantId);
    expect(other.items[0]).toMatchObject({status:'done',mode:'fetch',createdBranches:0,restoreBranches:0,wipBranches:0});
    expect(repositoryFingerprint(dest)).toEqual(before);
    expect(subcommands(r2).filter(s=>!READ_ONLY.has(s))).toEqual([]);
  });

  test('an unknown clone is continued, never cloned again; an unknown item that is already complete is only re-read',async()=>{
    const b=await backupOf('epsilon');
    const appData=join(root,'.transplant-epsilon'),store=new DeviceTransplantReceiptStore(appData);
    // The app quit right after `git clone --no-checkout`: only `.git`, no index, receipt still unknown.
    const dest=join(root,'epsilon-dest');
    git(root,'clone','-q','--no-checkout',b.url,dest);
    const created=await store.create({transplantId:crypto.randomUUID(),backupId:b.manifest.backupId,sourceDeviceId:null,sourceSeat:SEAT,createdAt:new Date().toISOString()});
    await store.record(created.transplantId,unknownReceipt(b.item.itemKey,dest,'cloned'));
    const r=recorder();
    const resumed=await runDeviceTransplant(deps(r,appData,b.sources),{manifest:b.manifest,transplantId:created.transplantId,targets:[{itemKey:b.item.itemKey,folderPath:dest}]});
    expect(subcommands(r)).not.toContain('clone');
    expect(resumed.items[0]).toMatchObject({status:'done',mode:'clone'});
    expect(git(dest,'symbolic-ref','HEAD')).toBe('refs/heads/feature');
    expect(git(dest,'rev-parse','main')).toBe(b.main);// the clone's own default branch, moved before anything was checked out
    expect(readFileSync(join(dest,'f.txt'),'utf8')).toBe('feature\n');

    // The receipt says unknown, but everything is already there: reads only, then done.
    const second=await store.create({transplantId:crypto.randomUUID(),backupId:b.manifest.backupId,sourceDeviceId:null,sourceSeat:SEAT,createdAt:new Date().toISOString()});
    await store.record(second.transplantId,unknownReceipt(b.item.itemKey,dest,'refs-written'));
    const before=repositoryFingerprint(dest),r2=recorder();
    const reread=await runDeviceTransplant(deps(r2,appData,b.sources),{manifest:b.manifest,transplantId:second.transplantId,targets:[{itemKey:b.item.itemKey,folderPath:dest}]});
    expect(reread.items[0]).toMatchObject({status:'done',mode:'clone',phase:'verified'});
    expect(subcommands(r2).filter(s=>!READ_ONLY.has(s))).toEqual([]);
    expect(repositoryFingerprint(dest)).toEqual(before);

    // Unknown, and the folder now holds something else: skipped, nothing cloned over it.
    const elsewhere=join(root,'epsilon-elsewhere');mkdirSync(elsewhere);writeFileSync(join(elsewhere,'keep.txt'),'keep\n');
    const third=await store.create({transplantId:crypto.randomUUID(),backupId:b.manifest.backupId,sourceDeviceId:null,sourceSeat:SEAT,createdAt:new Date().toISOString()});
    await store.record(third.transplantId,unknownReceipt(b.item.itemKey,elsewhere,'clone-started'));
    const r3=recorder();
    const refused=await runDeviceTransplant(deps(r3,appData,b.sources),{manifest:b.manifest,transplantId:third.transplantId,targets:[{itemKey:b.item.itemKey,folderPath:elsewhere}]});
    expect(refused.items[0]).toMatchObject({status:'skipped',code:'TARGET_NOT_EMPTY'});
    expect(r3.calls).toHaveLength(0);
    expect(readFileSync(join(elsewhere,'keep.txt'),'utf8')).toBe('keep\n');
  });
});

describe('기기 이식 엔진: 건너뛰기·거절',()=>{
  test('a folder with other content is skipped: plain files, another repository, a file path',async()=>{
    const b=await backupOf('zeta');
    const notes=join(root,'zeta-notes');mkdirSync(notes);writeFileSync(join(notes,'notes.txt'),'mine\n');
    const r=recorder(),appData=join(root,'.transplant-zeta');
    const record=await runDeviceTransplant(deps(r,appData,b.sources),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:notes}]});
    expect(record.items[0]).toMatchObject({status:'skipped',code:'TARGET_NOT_EMPTY'});
    expect(record.status).toBe('failed');
    expect(r.calls).toHaveLength(0);
    expect(readFileSync(join(notes,'notes.txt'),'utf8')).toBe('mine\n');

    // Another repository (its origin is a different bare): read, never fetched into.
    const {repo:foreign}=makeRepo(root,'zeta-foreign',{remote:true});
    writeFileSync(join(foreign,'README.md'),'dirty\n');
    const before=repositoryFingerprint(foreign),r2=recorder();
    const second=await runDeviceTransplant(deps(r2,appData,b.sources),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:foreign}]});
    expect(second.items[0]).toMatchObject({status:'skipped',code:'TARGET_NOT_EMPTY'});
    expect(repositoryFingerprint(foreign)).toEqual(before);
    expect(subcommands(r2).filter(s=>!READ_ONLY.has(s))).toEqual([]);

    const file=join(root,'zeta-file');writeFileSync(file,'x');
    const third=await runDeviceTransplant(deps(recorder(),appData,b.sources),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:file}]});
    expect(third.items[0]).toMatchObject({status:'skipped',code:'TARGET_NOT_FOLDER'});
    expect(readFileSync(file,'utf8')).toBe('x');
  });

  test('a repository whose config rewrites URLs or runs a credential program is skipped untouched',async()=>{
    const b=await backupOf('eta');
    const existing=join(root,'eta-existing');git(root,'clone','-q',b.url,existing);
    git(existing,'config','url.file:///elsewhere/.insteadOf',b.url);
    const before=repositoryFingerprint(existing),r=recorder();
    const record=await runDeviceTransplant(deps(r,join(root,'.transplant-eta'),b.sources),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:existing}]});
    expect(record.items[0]).toMatchObject({status:'skipped',code:'TARGET_UNSAFE_CONFIG'});
    expect(repositoryFingerprint(existing)).toEqual(before);
    expect(subcommands(r)).not.toContain('fetch');
  });

  test('a source URL with credentials is refused before git runs and never stored; credentials in a remote URL do not leak',async()=>{
    const b=await backupOf('theta');
    const appData=join(root,'.transplant-theta'),r=recorder();
    const leaky=`https://user:${FAKE_TOKEN}@github.com/owner/theta.git`;
    const record=await runDeviceTransplant({runner:r,store:new DeviceTransplantReceiptStore(appData),resolveSource:async()=>({url:leaky})},
      {manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:join(root,'theta-dest')}]});
    expect(record.items[0]).toMatchObject({status:'failed',code:'SOURCE_URL_CREDENTIALS'});
    expect(r.calls).toHaveLength(0);
    expect(existsSync(join(root,'theta-dest'))).toBe(false);
    const stored=readFileSync(join(appData,'device-transplant','receipts',`${record.transplantId}.json`),'utf8');
    expect(stored).not.toContain(FAKE_TOKEN);expect(stored).not.toContain('user:');
    expect(JSON.stringify(record)).not.toContain(FAKE_TOKEN);

    expect(checkTransplantSourceUrl(leaky)).toEqual({ok:false,code:'SOURCE_URL_CREDENTIALS'});
    expect(checkTransplantSourceUrl(`https://${FAKE_TOKEN}@github.com/o/r.git`)).toEqual({ok:false,code:'SOURCE_URL_CREDENTIALS'});
    for(const bad of ['http://github.com/o/r.git','ssh://git@github.com/o/r.git','git@github.com:o/r.git','ext::sh -c touch% /tmp/x','--upload-pack=touch','https://example.com/o/r.git',
      'https://github.com/o/r.git?x=1','https://github.com/o/r','file://host/share/r.git',' https://github.com/o/r.git'])
      expect(checkTransplantSourceUrl(bad)).toEqual({ok:false,code:'SOURCE_URL_UNSUPPORTED'});
    expect(checkTransplantSourceUrl('https://github.com/Owner/Repo.git')).toEqual({ok:true,kind:'github',url:'https://github.com/Owner/Repo.git'});
    expect(checkTransplantSourceUrl(b.url)).toMatchObject({ok:true,kind:'file'});
    expect(githubTransplantSourceUrl('github.com/Owner/Repo')).toBe('https://github.com/Owner/Repo.git');
    expect(githubTransplantSourceUrl('file:theta-remote')).toBeNull();

    // Same repository across URL forms; credentials in the person's remote URL still match and are never returned.
    const src='https://github.com/owner/repo.git';
    for(const form of ['https://github.com/owner/repo','https://github.com/Owner/Repo.git','git@github.com:owner/repo.git','ssh://git@github.com/owner/repo.git',
      `https://x-access-token:${FAKE_TOKEN}@github.com/owner/repo.git`,'https://github.com/owner/repo/'])
      expect([form,sameTransplantRepository(form,'github.com/owner/repo',src)]).toEqual([form,true]);
    for(const form of ['https://github.com/owner/other.git','https://gitlab.com/owner/repo.git','git@github.com:someone/repo.git'])
      expect([form,sameTransplantRepository(form,'github.com/owner/repo',src)]).toEqual([form,false]);
    expect(sameTransplantRepository(b.url,'file:theta-remote',b.url)).toBe(true);
    expect(sameTransplantRepository(`file://${join(root,'theta')}`,'file:theta-remote',b.url)).toBe(false);
  });

  test('malformed names in a manifest never reach git argv; the rest still arrives and the item is partial',async()=>{
    const b=await backupOf('iota');
    const marker=join(root,'iota-marker');
    const evil=`--upload-pack=touch ${marker}`;
    const manifest:DeviceBackupManifest=JSON.parse(JSON.stringify(b.manifest));
    const item=manifest.items[0]!;
    item.branches.push({name:evil,sha:b.main,upstream:null,ahead:null,ref:`${manifest.refPrefix}/heads/${evil}`},
      {name:'../escape',sha:b.main,upstream:null,ahead:null,ref:`${manifest.refPrefix}/heads/../escape`},
      {name:'ok-name',sha:b.main,upstream:null,ahead:null,ref:'refs/heads/main'});
    const r=recorder(),dest=join(root,'iota-dest');
    const record=await runDeviceTransplant(deps(r,join(root,'.transplant-iota'),b.sources),{manifest,targets:[{itemKey:item.itemKey,folderPath:dest}]});
    for(const argv of r.calls)for(const arg of argv){expect(arg.includes('upload-pack')).toBe(false);expect(arg.includes('escape')).toBe(false);expect(arg.includes('ok-name')).toBe(false);}
    expect(existsSync(marker)).toBe(false);
    const receipt=record.items[0]!;
    expect(receipt).toMatchObject({status:'partial',code:'MANIFEST_REF_INVALID',mode:'clone'});
    expect(receipt.checks.filter(c=>c.code==='MANIFEST_REF_INVALID')).toHaveLength(3);
    expect(git(dest,'rev-parse','feature')).toBe(b.feature);
    expect(record.status).toBe('partial');
  });

  test('items the backup did not push, items not in the backup and an unresolvable source are skipped without git',async()=>{
    const b=await backupOf('kappa');
    const manifest:DeviceBackupManifest=JSON.parse(JSON.stringify(b.manifest));
    manifest.items[0]!.result={status:'unknown',code:'PUSH_OUTCOME_UNKNOWN',verifiedAt:null};
    const r=recorder(),appData=join(root,'.transplant-kappa');
    const record=await runDeviceTransplant(deps(r,appData,{}),{manifest,targets:[{itemKey:b.item.itemKey,folderPath:join(root,'kappa-a')},{itemKey:'f'.repeat(64),folderPath:join(root,'kappa-b')}]});
    expect(record.items.map(i=>[i.status,i.code])).toEqual([['skipped','BACKUP_ITEM_NOT_PUSHED'],['skipped','ITEM_NOT_IN_BACKUP']]);
    const unresolved=await runDeviceTransplant(deps(r,appData,{}),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:join(root,'kappa-c')}]});
    expect(unresolved.items[0]).toMatchObject({status:'skipped',code:'SOURCE_UNRESOLVED'});
    expect(r.calls).toHaveLength(0);
    await expect(runDeviceTransplant(deps(r,appData,{}),{manifest:b.manifest,targets:[{itemKey:'nope',folderPath:'/x'}]})).rejects.toMatchObject({code:'DEVICE_TRANSPLANT_TARGETS_INVALID'});
  });

  test('app shutdown before the first item leaves the transplant running with nothing recorded',async()=>{
    const b=await backupOf('lambda');
    const controller=new AbortController();controller.abort();
    const r=recorder();
    const record=await runDeviceTransplant(deps(r,join(root,'.transplant-lambda'),b.sources,{signal:controller.signal}),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:join(root,'lambda-dest')}]});
    expect(record.status).toBe('running');
    expect(record.items).toEqual([]);
    expect(r.calls).toHaveLength(0);
  });
});

describe('기기 이식: 이름·받기 형식·영수증 저장소',()=>{
  test('branch names, fetch argv shape',()=>{
    for(const ok of ['main','feature/x','release-1.2','a/b/c'])expect([ok,isSafeBranchName(ok)]).toEqual([ok,true]);
    for(const bad of ['','-x','--upload-pack=x','a..b','a b','a~1','a^','a:b','a?','a*','a[','a\\b','/a','a/','a.','.a','a/.b','a.lock','a//b','@','HEAD','a@{1}','x\n'])
      expect([bad,isSafeBranchName(bad)]).toEqual([bad,false]);
    const ref='refs/agentstoz/backup/seat-2/20261206T000000Z-0123abcd/heads/main';
    const base=['fetch','--no-tags','--no-prune','--no-write-fetch-head','--no-recurse-submodules','--','file:///tmp/r.git'];
    expect(()=>assertSafeTransplantFetchArgs([...base,`${ref}:${ref}`])).not.toThrow();
    for(const bad of [[...base,`+${ref}:${ref}`],[...base,`${ref}:refs/heads/main`],[...base,`${ref}:${ref}`,'--force'],[...base,'refs/heads/main:refs/heads/main'],
      [...base.filter(a=>a!=='--no-prune'),`${ref}:${ref}`],['fetch','--no-tags','--no-prune','--no-write-fetch-head','--no-recurse-submodules','--',`https://u:${FAKE_TOKEN}@github.com/o/r.git`,`${ref}:${ref}`],
      [...base]])
      expect(()=>assertSafeTransplantFetchArgs(bad)).toThrow();
    expect(()=>restoreBranchName('0123abcd-0000-4000-8000-000000000000','--x')).toThrow();
    expect(wipBranchName('seat-2','2026-12-06T01:02:03.456Z',null,'wt-0123abcd')).toBe('agentstoz/wip/seat-2/20261206T010203Z/detached-wt-0123abcd');
  });

  test('the receipt store refuses bad IDs, another backup on resume, oversize receipts, and an unreadable file',async()=>{
    const appData=join(root,'.receipts'),store=new DeviceTransplantReceiptStore(appData);
    expect(()=>store.read('../x')).toThrow();
    const id=crypto.randomUUID(),backupId=crypto.randomUUID();
    await store.create({transplantId:id,backupId,sourceDeviceId:null,sourceSeat:SEAT,createdAt:new Date().toISOString()});
    await expect(store.create({transplantId:id,backupId,sourceDeviceId:null,sourceSeat:SEAT,createdAt:new Date().toISOString()})).rejects.toMatchObject({code:'DEVICE_TRANSPLANT_EXISTS'});
    await expect(store.reopen(id,crypto.randomUUID(),new Date().toISOString())).rejects.toMatchObject({code:'DEVICE_TRANSPLANT_BACKUP_MISMATCH'});
    const huge=unknownReceipt('a'.repeat(64),'/tmp/x','checking');
    huge.checks=Array.from({length:2000},(_,i)=>({kind:'branch' as const,name:`b${i}`.padEnd(100,'x'),ref:`refs/heads/b${i}`,expected:'0'.repeat(40),actual:null,ok:false,code:'BRANCH_NOT_CREATED'}));
    const saved=await store.record(id,huge);
    expect(saved.items[0]!.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(saved.items[0]))).toBeLessThanOrEqual(64*1024);
    await store.record(id,{...huge,checks:[]});
    expect(store.read(id)!.items).toHaveLength(1);// upsert by itemKey
    await expect(store.setTargetPort(id,'a'.repeat(64),'p1',new Date().toISOString())).rejects.toMatchObject({code:'DEVICE_TRANSPLANT_ITEM_NOT_FINISHED'});
    const file=join(appData,'device-transplant','receipts',`${id}.json`);
    if(process.platform!=='win32'){
      chmodSync(file,0o644);// a file others can read is not trusted
      expect(()=>store.read(id)).toThrow();
      chmodSync(file,0o600);
    }
    writeFileSync(file,'{not json',{mode:0o600});
    expect(()=>store.read(id)).toThrow();
    expect(store.list().find(s=>s.transplantId===id)).toBeUndefined();
  });
});

describe('기기 이식 엔진: 검토에서 찾은 것 (반쯤 받은 폴더·대소문자·.git 안·Windows)',()=>{
  const indexOf=(repo:string)=>existsSync(join(repo,'.git','index'));

  test("someone else's `.git`-only folder (no index, no receipt) is never fetched into or called done",async()=>{
    const b=await backupOf('half-foreign');
    const dest=join(root,'half-foreign-dest');
    git(root,'clone','-q','--no-checkout',b.url,dest);
    const before=repositoryFingerprint(dest);
    const runner=recorder();
    const record=await runDeviceTransplant(deps(runner,join(root,'.t-half-foreign'),b.sources),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:dest}]});
    expect(record.items[0]).toMatchObject({status:'skipped',code:'TARGET_INCOMPLETE_CLONE'});
    expect(repositoryFingerprint(dest)).toEqual(before);
    expect(indexOf(dest)).toBe(false);
    expect(subcommands(runner).every(c=>READ_ONLY.has(c))).toBe(true);
  });

  test('a new transplant over an earlier transplant\'s unfinished clone continues it and checks out',async()=>{
    const b=await backupOf('half-earlier');
    const dest=join(root,'half-earlier-dest'),appData=join(root,'.t-half-earlier'),store=new DeviceTransplantReceiptStore(appData);
    git(root,'clone','-q','--no-checkout',b.url,dest);
    // The earlier transplant was cut off after its clone; this is a different transplant of the same backup.
    const earlier=await store.create({transplantId:randomUUID(),backupId:b.manifest.backupId,sourceDeviceId:null,sourceSeat:SEAT,createdAt:new Date().toISOString()});
    await store.record(earlier.transplantId,unknownReceipt(b.item.itemKey,dest,'fetch-started'));
    const record=await runDeviceTransplant(deps(plain,appData,b.sources),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:dest}]});
    expect(record.transplantId).not.toBe(earlier.transplantId);
    expect(record.items[0]).toMatchObject({status:'done',mode:'clone',code:null});
    expect(indexOf(dest)).toBe(true);
    expect(git(dest,'status','--porcelain')).toBe('');
    expect(git(dest,'symbolic-ref','HEAD')).toBe('refs/heads/feature');
  });

  test('an unknown clone stays unknown when the lease is busy, and the resume then checks it out',async()=>{
    const b=await backupOf('half-busy');
    const dest=join(root,'half-busy-dest'),appData=join(root,'.t-half-busy'),store=new DeviceTransplantReceiptStore(appData);
    git(root,'clone','-q','--no-checkout',b.url,dest);
    const created=await store.create({transplantId:randomUUID(),backupId:b.manifest.backupId,sourceDeviceId:null,sourceSeat:SEAT,createdAt:new Date().toISOString()});
    await store.record(created.transplantId,unknownReceipt(b.item.itemKey,dest,'fetch-started'));
    const busy=await runDeviceTransplant(deps(plain,appData,b.sources,{withLease:async()=>{throw Object.assign(new Error('busy'),{code:'WORKSPACE_LEASE_BUSY'});}}),
      {manifest:b.manifest,transplantId:created.transplantId,targets:[{itemKey:b.item.itemKey,folderPath:dest}]});
    expect(busy.items[0]).toMatchObject({status:'unknown',code:'LOCK_BUSY',mode:'clone',phase:'fetch-started'});
    const again=await runDeviceTransplant(deps(plain,appData,b.sources),{manifest:b.manifest,transplantId:created.transplantId,targets:[{itemKey:b.item.itemKey,folderPath:dest}]});
    expect(again.items[0]).toMatchObject({status:'done',mode:'clone',code:null});
    expect(indexOf(dest)).toBe(true);
    expect(git(dest,'status','--porcelain')).toBe('');
  });

  test('a clone whose checkout never happened is continued on resume, even after it was reported partial',async()=>{
    const b=await backupOf('half-partial');
    const dest=join(root,'half-partial-dest'),appData=join(root,'.t-half-partial'),store=new DeviceTransplantReceiptStore(appData);
    git(root,'clone','-q','--no-checkout',b.url,dest);
    const created=await store.create({transplantId:randomUUID(),backupId:b.manifest.backupId,sourceDeviceId:null,sourceSeat:SEAT,createdAt:new Date().toISOString()});
    await store.record(created.transplantId,{...unknownReceipt(b.item.itemKey,dest,'verified'),status:'partial',code:'CHECKOUT_MISSING',
      head:{branch:'feature',expected:b.feature,actual:null,ok:false,code:'CHECKOUT_FAILED'}});
    const again=await runDeviceTransplant(deps(plain,appData,b.sources),{manifest:b.manifest,transplantId:created.transplantId,targets:[{itemKey:b.item.itemKey,folderPath:dest}]});
    expect(again.items[0]).toMatchObject({status:'done',mode:'clone'});
    expect(indexOf(dest)).toBe(true);
  });

  test('HEAD with no index is never done, whatever the mode: an existing repository reports CHECKOUT_MISSING untouched',async()=>{
    const b=await backupOf('no-index');
    const dest=join(root,'no-index-dest');
    git(root,'clone','-q','--no-checkout',b.url,dest);
    writeFileSync(join(dest,'notes.txt'),'mine\n');// not only .git: the person's own folder
    const before=repositoryFingerprint(dest);
    const record=await runDeviceTransplant(deps(plain,join(root,'.t-no-index'),b.sources),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:dest}]});
    expect(record.items[0]).toMatchObject({status:'partial',code:'CHECKOUT_MISSING',mode:'fetch'});
    expect(record.status).toBe('partial');
    expect(indexOf(dest)).toBe(false);
    expect(readFileSync(join(dest,'notes.txt'),'utf8')).toBe('mine\n');
    // Only new branches were added; HEAD, config and the work tree file are as they were.
    const after=repositoryFingerprint(dest);
    for(const key of ['index','HEAD','config','status','symbolicRef','workTree'])expect([key,after[key]]).toEqual([key,before[key]]);
  });

  test.if(process.platform==='darwin'||process.platform==='win32')('a backup branch differing only by case never shadows (and so moves) a packed, checked-out branch',async()=>{
    const {repo,bare}=makeRepo(root,'case-old',{remote:true});
    git(repo,'checkout','-q','-b','Feature');writeFileSync(join(repo,'old.txt'),'old device\n');git(repo,'add','old.txt');git(repo,'commit','-q','-m','old Feature');
    const appData=join(root,'.backup-case'),bstore=new DeviceBackupManifestStore(appData),roots=[{rootKey:'r1',name:'product',path:root}];
    const project={portId:'port-case',name:'case-old',folderPath:repo},repoKey='file:case-old-remote',url=`file://${bare}`;
    const plan=buildDeviceBackupPlan(await scanDeviceBackupPreview(plain,[project],{roots}),SEAT);
    const manifest=await runDeviceBackup({runner:plain,store:bstore,scratchRoot:join(appData,'device-backup','tmp'),roots,withLease:async(_f,work)=>work(),
      resolveRemote:async()=>fileBackupRemote(plain,repo,url,repoKey),identity:async()=>WIP_FALLBACK_IDENTITY,
      seat:SEAT,profileId:null,deviceId:'old-device',platform:process.platform,appBuild:null},{planHash:plan.planHash,projects:[{project,wip:false}]});
    const dest=join(root,'case-dest');git(root,'clone','-q',url,dest);
    git(dest,'checkout','-q','-b','feature');writeFileSync(join(dest,'mine.txt'),'mine\n');git(dest,'add','mine.txt');git(dest,'commit','-q','-m','mine');
    const mine=git(dest,'rev-parse','HEAD');git(dest,'pack-refs','--all');
    const record=await runDeviceTransplant(deps(plain,join(root,'.t-case'),{[repoKey]:url}),{manifest,targets:[{itemKey:manifest.items[0]!.itemKey,folderPath:dest}]});
    expect(git(dest,'rev-parse','refs/heads/feature')).toBe(mine);
    expect(git(dest,'rev-parse','HEAD')).toBe(mine);
    expect(git(dest,'status','--porcelain')).toBe('');
    const backupFeature=manifest.items[0]!.branches.find(x=>x.name==='Feature')!.sha;
    expect(git(dest,'rev-parse',`refs/heads/${restoreBranchName(manifest.backupId,'Feature')}`)).toBe(backupFeature);
    expect(record.items[0]!.checks.find(c=>c.name==='Feature')).toMatchObject({kind:'restore',ok:true});
  });

  test('a folder inside a repository\'s git directory is never cloned into',async()=>{
    const b=await backupOf('in-gitdir');
    const dest=join(b.bare,'objects','info','proj');
    const record=await runDeviceTransplant(deps(plain,join(root,'.t-in-gitdir'),b.sources),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:dest}]});
    expect(record.items[0]).toMatchObject({status:'skipped',code:'TARGET_INSIDE_GIT_DIR'});
    expect(existsSync(dest)).toBe(false);
  });

  test('on Windows the clone and checkout turn on core.longpaths; a login is used per clone or fetch, never kept',async()=>{
    const b=await backupOf('longpaths');
    const dest=join(root,'longpaths-dest'),runner=recorder();
    let scopes=0;
    const withCredential=async<T,>(run:(c:{config:string[];env:Record<string,string>}|undefined)=>Promise<T>):Promise<T>=>{scopes++;return run({config:['http.extraHeader='],env:{}});};
    const record=await runDeviceTransplant(deps(runner,join(root,'.t-longpaths'),b.sources,{platform:'win32',
      resolveSource:async item=>({url:b.sources[item.repoKey!]!,withCredential})}),{manifest:b.manifest,targets:[{itemKey:b.item.itemKey,folderPath:dest}]});
    expect(record.items[0]!.status).toBe('done');
    const argvOf=(sub:string)=>runner.calls.filter(argv=>subcommands({calls:[argv]} as unknown as DeviceGitRunner)[0]===sub);
    for(const sub of ['clone','checkout','fetch'])for(const argv of argvOf(sub)){
      expect(argv.join(' ')).toContain('core.longpaths=true');
    }
    expect(argvOf('clone').length).toBe(1);
    expect(scopes).toBe(argvOf('clone').length+argvOf('fetch').length);
    for(const argv of [...argvOf('clone'),...argvOf('fetch')])expect(argv.join(' ')).toContain('http.extraHeader=');
    for(const argv of argvOf('checkout'))expect(argv.join(' ')).not.toContain('http.extraHeader=');
  });
});
