import {afterAll,beforeAll,describe,expect,test} from 'bun:test';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DeviceGitRunner,ensureEmptyHooksDir} from '../src/deviceGitRunner';
import {DeviceBackupManifestStore} from '../src/deviceBackupManifest';
import {fileBackupRemote} from '../src/deviceBackupPush';
import {buildDeviceBackupPlan,runDeviceBackup} from '../src/deviceBackupRun';
import {scanDeviceBackupPreview} from '../src/deviceBackupScan';
import {WIP_FALLBACK_IDENTITY} from '../src/deviceBackupSnapshot';
import {
  DEVICE_TRANSPLANT_PATH,DEVICE_TRANSPLANT_PLAN_TTL_MS,canonicalTransplantFolder,createDeviceTransplantHost,handleDeviceTransplantRequest,
  transplantGithubWebUrl,type DeviceTransplantHost,
} from '../src/deviceTransplantRoutes';
import {DeviceTransplantReceiptStore} from '../src/deviceTransplantReceipts';
import {detectProjectMemory,linkMemoryFromManifest} from '../project-memory-server';
import {GIT,git,makeRepo,removeDir,repositoryFingerprint,tempDir} from './helpers/deviceBackupRepos';

/**
 * 기기 이식 route (src/deviceTransplantRoutes.ts): the old device's real backup → export → import on a "new device" (another
 * app-data folder and root) → preview → plan → run → registration (step 4) and memory link (step 5) → verify.
 * Every remote is a local bare repository reached through file://. No network, GitHub or Supabase.
 */
const SEAT='seat-2';
const OLD_DEVICE=randomUUID();
let root='',hooks='',plain:DeviceGitRunner;
beforeAll(()=>{root=tempDir('transplant-routes');hooks=ensureEmptyHooksDir(join(root,'.hooks'));plain=new DeviceGitRunner(GIT,hooks);});
afterAll(()=>removeDir(root));

/** The old device: main with an unpushed commit, `feature` checked out and never pushed, an uncommitted edit. */
async function oldDeviceBackup(name:string,options:{memoryId?:string}={}){
  const product=join(root,'old',name);mkdirSync(product,{recursive:true});
  const {repo,bare}=makeRepo(product,name,{remote:true});
  writeFileSync(join(repo,'main.txt'),'main local\n');git(repo,'add','main.txt');git(repo,'commit','-q','-m','main local');
  git(repo,'checkout','-q','-b','feature');writeFileSync(join(repo,'f.txt'),'feature\n');git(repo,'add','f.txt');git(repo,'commit','-q','-m','feature');
  writeFileSync(join(repo,'README.md'),'uncommitted change\n');
  const appData=join(root,`.old-${name}`),store=new DeviceBackupManifestStore(appData),roots=[{rootKey:'r1',name:'product',path:product}];
  const project={portId:`port-${name}`,name,folderPath:repo,memoryId:options.memoryId??null},repoKey=`file:${name}-remote`,url=`file://${bare}`;
  const plan=buildDeviceBackupPlan(await scanDeviceBackupPreview(plain,[project],{roots}),SEAT);
  const manifest=await runDeviceBackup({runner:plain,store,scratchRoot:join(appData,'device-backup','tmp'),roots,withLease:async(_f,work)=>work(),
    resolveRemote:async()=>fileBackupRemote(plain,repo,url,repoKey),identity:async()=>WIP_FALLBACK_IDENTITY,
    seat:SEAT,profileId:null,deviceId:OLD_DEVICE,platform:process.platform,appBuild:null},{planHash:plan.planHash,projects:[{project,wip:true}]});
  const item=manifest.items[0]!;
  expect(item.result.status).toBe('pushed');
  return {appData,manifest,item,bare:bare!,url,repoKey,sha:(branch:string)=>item.branches.find(b=>b.name===branch)!.sha};
}

type Port={id:string;name:string;folderPath:string;githubUrl:string|null};
/** A "new device": its own app data and one registered root named like the old one. */
function newDevice(sources:Record<string,string>,options:{appData?:string;clock?:{now:number}}={}){
  const id=randomUUID().slice(0,8);
  const appData=options.appData??join(root,`.new-${id}`),rootPath=join(root,`new-${id}`,'product');
  mkdirSync(rootPath,{recursive:true});
  const ports:Port[]=[],leases:string[]=[];
  const host=createDeviceTransplantHost({
    appDataDir:appData,platform:process.platform,allowLocal:true,
    roots:async()=>[{id:'root-1',name:'product',path:rootPath}],
    runner:async()=>plain,
    withLease:async(folder,work)=>{leases.push(folder);return work();},
    resolveSource:async item=>sources[item.repoKey!]?{url:sources[item.repoKey!]!}:{skip:'SOURCE_UNRESOLVED'},
    registerProject:async({name,folderPath,githubUrl})=>{
      const prior=ports.find(p=>p.folderPath===folderPath);
      if(prior)return {portId:prior.id,created:false};
      const port={id:randomUUID(),name,folderPath,githubUrl};ports.push(port);return {portId:port.id,created:true};
    },
    linkMemory:(folder,memoryId)=>{const link=linkMemoryFromManifest(folder,memoryId);return link.state==='created'?{state:'created'}:{state:'exists',matches:link.matches};},
    projectFolder:async portId=>ports.find(p=>p.id===portId)?.folderPath??null,
    memoryIdAt:folder=>detectProjectMemory(folder).config?.memoryId??null,
    ...(options.clock?{now:()=>new Date(options.clock!.now)}:{}),
  });
  return {host,appData,rootPath,ports,leases};
}

function request(body:unknown,contentType='application/json',path=DEVICE_TRANSPLANT_PATH){
  return new Request(`http://127.0.0.1:3001${path}`,{method:'POST',headers:{'content-type':contentType},body:typeof body==='string'?body:JSON.stringify(body)});
}
async function post<T=Record<string,any>>(host:DeviceTransplantHost,body:unknown,authorized=true):Promise<{status:number;json:T&{success:boolean;code?:string;error?:string}}>{
  const response=await handleDeviceTransplantRequest(request(body),host,authorized);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  return {status:response.status,json:await response.json() as any};
}
/** Export on the old device, import on the new one, confirm the one root pairing. */
async function carried(old:Awaited<ReturnType<typeof oldDeviceBackup>>,device:ReturnType<typeof newDevice>){
  const exporter=newDevice({},{appData:old.appData});
  const exported=await post<{fileName:string;text:string}>(exporter.host,{op:'export',backupId:old.manifest.backupId});
  expect(exported.status).toBe(200);
  const imported=await post(device.host,{op:'import',text:exported.json.text});
  expect(imported.status).toBe(200);
  return {exported:exported.json,rootChoices:{[old.manifest.roots[0]!.rootKey]:'root-1'}};
}
async function finished(host:DeviceTransplantHost){await host.current()?.done;}

describe('기기 이식 route: 문지기',()=>{
  test('only the app screen reaches it: anything else is refused before the body is read',async()=>{
    const {host}=newDevice({});
    const refused=await post(host,{op:'list'},false);
    expect(refused.status).toBe(403);
    expect(refused.json.code).toBe('DEVICE_TRANSPLANT_FORBIDDEN');
    const form=await handleDeviceTransplantRequest(request('op=list','application/x-www-form-urlencoded'),host,true);
    expect(form.status).toBe(400);
    const query=await handleDeviceTransplantRequest(request({op:'list'},'application/json',`${DEVICE_TRANSPLANT_PATH}?op=run`),host,true);
    expect(query.status).toBe(400);
    const unknown=await post(host,{op:'push'});
    expect([unknown.status,unknown.json.code]).toEqual([400,'DEVICE_TRANSPLANT_REQUEST_INVALID']);
    const listed=await post(host,{op:'list'});
    expect(listed.json).toMatchObject({success:true,transplants:[],running:null,imports:[]});
  });

  test('a file that is not a finished backup is refused with a field path, never stored',async()=>{
    const {host,appData}=newDevice({});
    const bad=await post(host,{op:'import',text:'{"version":1}'});
    expect(bad.status).toBe(400);
    expect(bad.json.success).toBe(false);
    expect(existsSync(join(appData,'device-transplant','imports'))).toBe(false);
  });
});

describe('기기 이식 route: 내보내기 → 가져오기 → 미리보기 → 계획 → 실행 → 등록 → 다시 확인',()=>{
  test('an absent folder gets a clone, a NEW folder-only project entry and the old memory link; verify reads it back',async()=>{
    const memoryId=randomUUID();
    const old=await oldDeviceBackup('alpha',{memoryId});
    const device=newDevice({[old.repoKey]:old.url});
    const {exported,rootChoices}=await carried(old,device);
    expect(exported.fileName).toMatch(/^agentstoz-backup-seat-2-.+\.json$/);
    expect(exported.text).not.toContain(root);
    // Importing the same file again is a no-op.
    const again=await post(device.host,{op:'import',text:exported.text});
    expect(again.json).toMatchObject({success:true,saved:false});
    const backupId=old.manifest.backupId;

    // Without a confirmed root the same-name root is only suggested: nothing can be ticked yet.
    const suggested=await post(device.host,{op:'preview',backupId});
    expect(suggested.status).toBe(200);
    expect(suggested.json.roots[0]).toMatchObject({state:'suggested',targetRootId:'root-1'});
    expect(suggested.json.items[0]).toMatchObject({selectable:false,reason:'MAPPING_BLOCKED',defaultInclude:false});
    expect(suggested.json.items[0].warnings.map((w:{code:string})=>w.code)).toContain('TRANSPLANT_ROOT_UNCONFIRMED');

    const preview=await post(device.host,{op:'preview',backupId,rootChoices});
    const dest=canonicalTransplantFolder(join(device.rootPath,'alpha'));
    expect(preview.json.items[0]).toMatchObject({itemKey:old.item.itemKey,name:'alpha',folderPath:dest,folderState:'absent',selectable:true,reason:null,
      defaultInclude:true,hasMemory:true,branches:2});
    expect(existsSync(dest)).toBe(false);// preview writes nothing

    const plan=await post(device.host,{op:'plan',backupId,rootChoices,include:[old.item.itemKey]});
    expect(plan.status).toBe(200);
    expect(plan.json.planHash).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.json.items).toEqual([{itemKey:old.item.itemKey,name:'alpha',action:'transplant',reason:null,folderPath:dest,folderState:'absent'}]);
    expect(Array.isArray(plan.json.checklist)).toBe(true);

    const run=await post(device.host,{op:'run',planId:plan.json.planId,planHash:plan.json.planHash});
    expect(run.json).toMatchObject({success:true,started:true,projectCount:1});
    // One plan, one run.
    const twice=await post(device.host,{op:'run',planId:plan.json.planId,planHash:plan.json.planHash});
    expect([twice.status,twice.json.code]).toEqual([409,'DEVICE_TRANSPLANT_PLAN_EXPIRED']);
    await finished(device.host);

    // The clone: the old device's current branch, the uncommitted work only as a branch.
    expect(git(dest,'symbolic-ref','HEAD')).toBe('refs/heads/feature');
    expect(git(dest,'rev-parse','refs/heads/main')).toBe(old.sha('main'));
    expect(readFileSync(join(dest,'README.md'),'utf8')).toBe('hello\n');
    expect(git(dest,'for-each-ref','--format=%(refname)','refs/heads/agentstoz/wip/')).toMatch(/^refs\/heads\/agentstoz\/wip\/seat-2\//);
    expect(device.leases).toContain(dest);

    // Step 4: a NEW entry with name and folder only (no port number); provenance stays in the receipt.
    expect(device.ports).toHaveLength(1);
    expect(device.ports[0]).toMatchObject({name:'alpha',folderPath:dest,githubUrl:null});
    const status=await post(device.host,{op:'status',transplantId:run.json.transplantId});
    expect(status.json).toMatchObject({running:false,interrupted:false,failure:null});
    expect(status.json.record).toMatchObject({status:'complete',backupId,sourceDeviceId:OLD_DEVICE,sourceSeat:SEAT});
    expect(status.json.record.items[0]).toMatchObject({status:'done',mode:'clone',targetPortId:device.ports[0]!.id,
      registration:{port:'created',memory:'linked'}});
    // Step 5: the clone's memory config was absent, so it is linked to the old memory (a Pull comes next).
    expect(detectProjectMemory(dest).config?.memoryId).toBe(memoryId);
    expect(Array.isArray(status.json.checklist)).toBe(true);
    const stored=readFileSync(join(device.appData,'device-transplant','receipts',`${run.json.transplantId}.json`),'utf8');
    expect(stored).not.toContain(root);

    // Step 8 again, read-only: refs, registration and memory all match.
    const before=repositoryFingerprint(dest);
    const verify=await post(device.host,{op:'verify',transplantId:run.json.transplantId});
    expect(verify.status).toBe(200);
    expect(verify.json.ok).toBe(true);
    expect(verify.json.items[0]).toMatchObject({checked:true,folder:'found',registered:true,memory:'match'});
    expect(verify.json.items[0].refs.ok).toBe(true);
    expect(verify.json.items[0].refs.total).toBeGreaterThan(0);
    expect(repositoryFingerprint(dest)).toEqual(before);

    const list=await post(device.host,{op:'list'});
    expect(list.json.transplants[0]).toMatchObject({transplantId:run.json.transplantId,status:'complete',interrupted:false});
    expect(list.json.imports[0]).toMatchObject({backupId,seat:SEAT,pushedCount:1});
  });

  test('an existing clone of the same repository keeps its branch, index and files; memory is left alone',async()=>{
    const old=await oldDeviceBackup('beta',{memoryId:randomUUID()});
    const device=newDevice({[old.repoKey]:old.url});
    const {rootChoices}=await carried(old,device);
    const dest=join(device.rootPath,'beta');
    git(device.rootPath,'clone','-q',old.url,dest);
    writeFileSync(join(dest,'README.md'),'my local edit on the new device\n');
    writeFileSync(join(dest,'scratch.txt'),'untracked here\n');
    const before=repositoryFingerprint(dest);

    const preview=await post(device.host,{op:'preview',backupId:old.manifest.backupId,rootChoices});
    expect(preview.json.items[0]).toMatchObject({folderState:'same-repo',selectable:true});
    const plan=await post(device.host,{op:'plan',backupId:old.manifest.backupId,rootChoices,include:[old.item.itemKey]});
    const run=await post(device.host,{op:'run',planId:plan.json.planId,planHash:plan.json.planHash});
    await finished(device.host);

    const after=repositoryFingerprint(dest);
    for(const key of ['HEAD','index','status','symbolicRef','workTree','config'] as const)expect([key,after[key]]).toEqual([key,before[key]!]);
    expect(readFileSync(join(dest,'README.md'),'utf8')).toBe('my local edit on the new device\n');
    expect(git(dest,'symbolic-ref','HEAD')).toBe('refs/heads/main');
    expect(git(dest,'rev-parse','refs/heads/feature')).toBe(old.sha('feature'));
    const status=await post(device.host,{op:'status',transplantId:run.json.transplantId});
    expect(status.json.record.items[0]).toMatchObject({status:'done',mode:'fetch',registration:{port:'created',memory:'existing-repository'}});
    expect(existsSync(join(dest,'.agent-memory','config.json'))).toBe(false);
    // 「다시 확인」: memory left alone on purpose is advice, not a failure that never goes away.
    const verify=await post(device.host,{op:'verify',transplantId:run.json.transplantId});
    expect(verify.json.items[0]).toMatchObject({checked:true,registered:true,memory:'left'});
    expect(verify.json.ok).toBe(true);
  });

  test('a folder with other content is never selectable, and a plan that ticks it is refused; the folder is untouched',async()=>{
    const old=await oldDeviceBackup('gamma');
    const device=newDevice({[old.repoKey]:old.url});
    const {rootChoices}=await carried(old,device);
    const dest=join(device.rootPath,'gamma');
    mkdirSync(dest,{recursive:true});writeFileSync(join(dest,'keep.txt'),'mine\n');
    const preview=await post(device.host,{op:'preview',backupId:old.manifest.backupId,rootChoices});
    expect(preview.json.items[0]).toMatchObject({folderState:'other',selectable:false,reason:'TARGET_NOT_EMPTY',defaultInclude:false});
    const plan=await post(device.host,{op:'plan',backupId:old.manifest.backupId,rootChoices,include:[old.item.itemKey]});
    expect([plan.status,plan.json.code]).toEqual([409,'DEVICE_TRANSPLANT_NOT_SELECTABLE']);
    const empty=await post(device.host,{op:'plan',backupId:old.manifest.backupId,rootChoices,include:[]});
    expect([empty.status,empty.json.code]).toEqual([400,'DEVICE_TRANSPLANT_NOTHING_SELECTED']);
    expect(readFileSync(join(dest,'keep.txt'),'utf8')).toBe('mine\n');
    expect(existsSync(join(dest,'.git'))).toBe(false);
    expect(device.ports).toEqual([]);
  });

  test('a plan runs only with its own hash and within ten minutes; a quitting app starts nothing',async()=>{
    const old=await oldDeviceBackup('delta');
    const clock={now:Date.parse('2026-12-06T00:00:00Z')};
    const device=newDevice({[old.repoKey]:old.url},{clock});
    const {rootChoices}=await carried(old,device);
    const body={op:'plan',backupId:old.manifest.backupId,rootChoices,include:[old.item.itemKey]};
    const plan=await post(device.host,body);
    const wrong=await post(device.host,{op:'run',planId:plan.json.planId,planHash:'0'.repeat(64)});
    expect([wrong.status,wrong.json.code]).toEqual([409,'DEVICE_TRANSPLANT_PLAN_MISMATCH']);
    clock.now+=DEVICE_TRANSPLANT_PLAN_TTL_MS+1;
    const late=await post(device.host,{op:'run',planId:plan.json.planId,planHash:plan.json.planHash});
    expect([late.status,late.json.code]).toEqual([409,'DEVICE_TRANSPLANT_PLAN_EXPIRED']);
    const fresh=await post(device.host,body);
    await device.host.shutdown();
    const quitting=await post(device.host,{op:'run',planId:fresh.json.planId,planHash:fresh.json.planHash});
    expect([quitting.status,quitting.json.code]).toEqual([503,'DEVICE_TRANSPLANT_SHUTTING_DOWN']);
    expect(existsSync(join(device.rootPath,'delta'))).toBe(false);
    expect(new DeviceTransplantReceiptStore(device.appData).list(10)).toEqual([]);
  });

  test('a backup that was never imported, an unknown transplant and a running backup export are plain errors',async()=>{
    const {host}=newDevice({});
    const missing=await post(host,{op:'preview',backupId:randomUUID()});
    expect([missing.status,missing.json.code]).toEqual([404,'DEVICE_TRANSPLANT_IMPORT_MISSING']);
    const none=await post(host,{op:'status',transplantId:randomUUID()});
    expect([none.status,none.json.code]).toEqual([404,'DEVICE_TRANSPLANT_NOT_FOUND']);
    const noBackup=await post(host,{op:'export',backupId:randomUUID()});
    expect([noBackup.status,noBackup.json.code]).toEqual([404,'DEVICE_TRANSPLANT_EXPORT_NOT_FOUND']);
  });

  test('the registered GitHub address is the web page of the backup repository, nothing else',()=>{
    expect(transplantGithubWebUrl('github.com/Owner/Repo')).toBe('https://github.com/Owner/Repo');
    expect(transplantGithubWebUrl('file:alpha-remote')).toBeNull();
    expect(transplantGithubWebUrl(null)).toBeNull();
  });
});

describe('기기 이식 route: 검토에서 찾은 것 (일부만 옮김·등록 중 종료·빈 폴더 정리·루트 밖 링크)',()=>{
  async function runPlan(device:ReturnType<typeof newDevice>,backupId:string,rootChoices:Record<string,string>,include:string[],extra:Record<string,unknown>={}){
    const plan=await post(device.host,{op:'plan',backupId,rootChoices,include,...extra});
    expect(plan.status).toBe(200);
    const run=await post(device.host,{op:'run',planId:plan.json.planId,planHash:plan.json.planHash,...(extra.transplantId?{transplantId:extra.transplantId}:{})});
    expect(run.status).toBe(200);
    await finished(device.host);
    return run.json.transplantId as string;
  }

  test('a partly moved project with a work tree is still registered; nothing is left to resume',async()=>{
    const old=await oldDeviceBackup('partial-reg');
    // One hidden ref is gone from the remote: the clone opens, the WIP branch cannot arrive.
    const wipRef=old.item.worktrees.find(w=>w.key==='main')!.wipRef!;
    git(old.bare,'update-ref','-d',wipRef);
    const device=newDevice({[old.repoKey]:old.url});
    const {rootChoices}=await carried(old,device);
    const id=await runPlan(device,old.manifest.backupId,rootChoices,[old.item.itemKey]);
    const status=await post(device.host,{op:'status',transplantId:id});
    expect(status.json.record.items[0]).toMatchObject({status:'partial',code:'BACKUP_REF_MISSING',mode:'clone',registration:{port:'created'}});
    expect(device.ports).toHaveLength(1);
    expect(status.json.resumable).toBe(false);
  });

  test('a registration cut short is resumable, and the resume registers without running git for the done item',async()=>{
    const old=await oldDeviceBackup('reg-cut');
    const device=newDevice({[old.repoKey]:old.url});
    const {rootChoices}=await carried(old,device);
    const id=await runPlan(device,old.manifest.backupId,rootChoices,[old.item.itemKey]);
    // As if the app quit between the engine's last write and step 4.
    const store=new DeviceTransplantReceiptStore(device.appData);
    const {registration:_dropped,...unregistered}=store.receipt(id,old.item.itemKey)!;
    await store.record(id,unregistered);
    device.ports.length=0;
    const status=await post(device.host,{op:'status',transplantId:id});
    expect(status.json.record.status).toBe('complete');
    expect(status.json.interrupted).toBe(false);
    expect(status.json.resumable).toBe(true);
    await runPlan(device,old.manifest.backupId,rootChoices,[old.item.itemKey],{transplantId:id});
    const after=await post(device.host,{op:'status',transplantId:id});
    expect(after.json.record.items[0]).toMatchObject({status:'done',registration:{port:'created'}});
    expect(device.ports).toHaveLength(1);
    expect(after.json.resumable).toBe(false);
  });

  test('a failed clone leaves no empty folders behind; a folder that was already there stays',async()=>{
    const old=await oldDeviceBackup('clone-fail');
    const device=newDevice({[old.repoKey]:old.url});
    const {rootChoices}=await carried(old,device);
    const overrides={[old.item.itemKey]:{targetRootId:'root-1',relPath:'deep/er/clone-fail'}};
    const plan=await post(device.host,{op:'plan',backupId:old.manifest.backupId,rootChoices,overrides,include:[old.item.itemKey]});
    expect(plan.status).toBe(200);
    // The remote disappears between the plan and the run.
    const { renameSync } = await import('node:fs');
    renameSync(old.bare,old.bare+'.gone');
    try{
      const run=await post(device.host,{op:'run',planId:plan.json.planId,planHash:plan.json.planHash});
      await finished(device.host);
      const status=await post(device.host,{op:'status',transplantId:run.json.transplantId});
      expect(status.json.record.items[0]).toMatchObject({status:'failed',code:'CLONE_FAILED'});
      expect(existsSync(join(device.rootPath,'deep'))).toBe(false);
      expect(existsSync(device.rootPath)).toBe(true);
    }finally{renameSync(old.bare+'.gone',old.bare);}
  });

  test('a link inside the root that leads outside it blocks the item',async()=>{
    const old=await oldDeviceBackup('outside');
    const device=newDevice({[old.repoKey]:old.url});
    const {rootChoices}=await carried(old,device);
    const elsewhere=join(root,'elsewhere-'+randomUUID().slice(0,8));mkdirSync(elsewhere,{recursive:true});
    const { symlinkSync } = await import('node:fs');
    symlinkSync(elsewhere,join(device.rootPath,'link'));
    const overrides={[old.item.itemKey]:{targetRootId:'root-1',relPath:'link/outside'}};
    const preview=await post(device.host,{op:'preview',backupId:old.manifest.backupId,rootChoices,overrides});
    expect(preview.json.items[0]).toMatchObject({mapStatus:'blocked',selectable:false,reason:'MAPPING_BLOCKED'});
    expect(preview.json.items[0].warnings.map((w:{code:string})=>w.code)).toContain('TRANSPLANT_TARGET_OUTSIDE_ROOT');
  });

  test('a link inside the root that leads into a repository\'s .git blocks the item before any folder is made',async()=>{
    const old=await oldDeviceBackup('into-gitdir');
    const device=newDevice({[old.repoKey]:old.url});
    const {rootChoices}=await carried(old,device);
    const other=join(device.rootPath,'other-repo');makeRepo(device.rootPath,'other-repo');
    const { symlinkSync } = await import('node:fs');
    symlinkSync(join(other,'.git'),join(device.rootPath,'gitlink'));
    const overrides={[old.item.itemKey]:{targetRootId:'root-1',relPath:'gitlink/into'}};
    const preview=await post(device.host,{op:'preview',backupId:old.manifest.backupId,rootChoices,overrides});
    expect(preview.json.items[0]).toMatchObject({mapStatus:'blocked',selectable:false});
    expect(preview.json.items[0].warnings.map((w:{code:string})=>w.code)).toContain('TRANSPLANT_RELPATH_GIT_DIR');
    expect(existsSync(join(other,'.git','into'))).toBe(false);
  });
});
