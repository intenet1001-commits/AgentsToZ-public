import {afterAll,beforeAll,describe,expect,test} from 'bun:test';
import {spawn,type ChildProcess,type SpawnOptions} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DeviceGitRunner,ensureEmptyHooksDir} from '../src/deviceGitRunner';
import {DeviceBackupManifestStore} from '../src/deviceBackupManifest';
import {deviceBackupRefPrefix,fileBackupRemote,type DeviceBackupRemote} from '../src/deviceBackupPush';
import {createDeviceBackupHost,deviceBackupSeat,DEVICE_BACKUP_PATH,handleDeviceBackupRequest,type DeviceBackupHostDeps} from '../src/deviceBackupRoutes';
import {GIT,git,makeRepo,removeDir,repositoryFingerprint,tempDir} from './helpers/deviceBackupRepos';
import {AGENTSTOZ_USE_MCP_TOOLS,agentsToZUseMcpActionForTool} from '../agentstoz-use-mcp-server';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
import {DEVICE_CREDENTIAL_ROWS,deviceDecideAckText} from '../src/deviceKeyBackupCatalog';

const FAKE_TOKEN='ghp_'+'R'.repeat(36);
let root='',runner:DeviceGitRunner;
beforeAll(()=>{root=tempDir('routes');runner=new DeviceGitRunner(GIT,ensureEmptyHooksDir(join(root,'.hooks')));});
afterAll(()=>removeDir(root));

function hostFor(name:string,overrides:Partial<DeviceBackupHostDeps>={}){
  const {repo,bare}=makeRepo(root,name,{remote:true});
  const calls={inventory:0,resolve:0};
  const deps:DeviceBackupHostDeps={appDataDir:join(root,`.app-${name}`),
    inventory:async()=>{calls.inventory++;return {projects:[{portId:`port-${name}`,name,folderPath:repo}],roots:[{rootKey:'r1',name:'product',path:root}]};},
    runner:async()=>runner,
    withLease:async(_folder,work)=>work(),
    resolveRemote:async item=>{calls.resolve++;return item.remote?.kind==='file'&&item.remote.pushUrl?fileBackupRemote(runner,item.repoRoot!,item.remote.pushUrl,item.remote.repoKey??'file'):{skip:'NO_REMOTE'};},
    device:async()=>({deviceId:'device-for-tests',profileId:null}),
    platform:process.platform,appBuild:null,...overrides};
  return {repo,bare:bare!,host:createDeviceBackupHost(deps),calls};
}
function post(body:unknown,contentType='application/json'){
  return new Request(`http://127.0.0.1:3001${DEVICE_BACKUP_PATH}`,{method:'POST',headers:{'content-type':contentType},body:typeof body==='string'?body:JSON.stringify(body)});
}
async function call(host:ReturnType<typeof hostFor>['host'],body:unknown,authorized=true){
  const response=await handleDeviceBackupRequest(post(body),host,authorized);
  return {status:response.status,body:await response.json() as Record<string,any>,text:''};
}
async function settle(host:ReturnType<typeof hostFor>['host']){await host.current()?.done;}

describe('기기 백업 라우트',()=>{
  test('only the app screen reaches it: anything else is refused before the body is read or a project is scanned',async()=>{
    const {host,calls}=hostFor('gate');
    const refused=await call(host,{op:'preview'},false);
    expect(refused.status).toBe(403);expect(refused.body.code).toBe('DEVICE_BACKUP_FORBIDDEN');expect(calls.inventory).toBe(0);
    const wrongType=await handleDeviceBackupRequest(post({op:'preview'},'text/plain'),host,true);expect(wrongType.status).toBe(400);
    expect((await call(host,{op:'delete-everything'})).status).toBe(400);
    expect((await call(host,[])).status).toBe(400);
    expect(calls.inventory).toBe(0);
  });

  test('반납 점검 (return-check): unbacked work from the same scan, the host\'s memory and key rows, no path or remote; app screen only',async()=>{
    const {repo,host,calls}=hostFor('return',{returnCheck:{memories:async()=>({items:[{name:'return',cloudBacked:false,hasGithub:true}],unreadable:0}),
      credentials:async()=>({rows:[{id:'voice.openai',present:true}],lastExport:null,needsFile:true})}});
    expect((await call(host,{op:'return-check'},false)).status).toBe(403);expect(calls.inventory).toBe(0);
    writeFileSync(join(repo,'notes.txt'),'not committed\n');
    const r=await call(host,{op:'return-check'});
    expect(r.status).toBe(200);
    // 2026-12-12 (finding B): the summary also carries ignored secret names, partial scans, detached-HEAD commits and stashes.
    // 2026-12-18: the changed files by who wrote them (names only, project-relative) and the port id that finds the memory row.
    expect(r.body.returnCheck.work.projects).toEqual([{name:'return',state:'ok',dirty:1,unpushed:0,localOnly:0,linkedWorktrees:0,unknown:false,
      ignoredSecretNames:[],ignoredSecretCount:0,ignoredUnread:false,partial:false,detachedUnpushed:0,stashes:0,
      changes:{user:['notes.txt'],userCount:1,unproven:[],unprovenCount:0,memory:0,generated:0},portId:'port-return'}]);
    expect(r.body.returnCheck.memories.items[0].cloudBacked).toBe(false);
    expect(r.body.returnCheck.credentials.needsFile).toBe(true);
    const text=JSON.stringify(r.body);expect(text).not.toContain(root);expect(text).not.toContain('file://');
    expect(calls.resolve).toBe(0);
    // A host without the extras (or whose extras fail) shows them as unreadable, never as ✅.
    const bare=hostFor('return-bare',{returnCheck:{memories:async()=>{throw new Error('boom');},credentials:async()=>{throw new Error('boom');}}});
    const unread=await call(bare.host,{op:'return-check'});
    expect(unread.body.returnCheck.memories).toBeNull();expect(unread.body.returnCheck.credentials).toBeNull();
    // M: one half failing never hides the other.
    const half=hostFor('return-half',{returnCheck:{memories:async()=>{throw new Error('cloud down');},credentials:async()=>({rows:[{id:'call.kat',present:false}],lastExport:null,needsFile:false})}});
    const partial=await call(half.host,{op:'return-check'});
    expect(partial.body.returnCheck.memories).toBeNull();
    expect(partial.body.returnCheck.credentials).toEqual({rows:[{id:'call.kat',present:false}],lastExport:null,needsFile:false});
  });

  test('반납 점검 (S4): the 「decide」 row tick is recorded with the time, read back, undone — app screen only, never a key',async()=>{
    const {host,calls}=hostFor('return-ack',{returnCheck:{memories:async()=>({items:[],unreadable:0}),credentials:async()=>({rows:[],lastExport:null,needsFile:false})},
      now:()=>new Date('2026-12-12T05:00:00.000Z')});
    const spec=DEVICE_CREDENTIAL_ROWS.find(r=>r.move==='decide')!,text=deviceDecideAckText(spec);
    // Refused off the app screen before anything is parsed or written.
    expect((await call(host,{op:'return-ack',rowId:spec.id,text,acknowledged:true},false)).status).toBe(403);
    expect((await call(host,{op:'return-check'})).body.returnCheck.acknowledgements).toEqual([]);
    const set=await call(host,{op:'return-ack',rowId:spec.id,text,acknowledged:true});
    expect(set.status).toBe(200);expect(set.body.acknowledgements).toEqual([{rowId:spec.id,text,at:'2026-12-12T05:00:00.000Z'}]);
    expect((await call(host,{op:'return-check'})).body.returnCheck.acknowledgements).toEqual([{rowId:spec.id,text,at:'2026-12-12T05:00:00.000Z'}]);
    // Only a decide row, only with the sentence shown now.
    expect((await call(host,{op:'return-ack',rowId:'ext-ai.tavily',text,acknowledged:true})).body.code).toBe('DEVICE_RETURN_ACK_INVALID');
    const stale=await call(host,{op:'return-ack',rowId:spec.id,text:'옛 문장',acknowledged:true});
    expect(stale.status).toBe(409);expect(stale.body.code).toBe('DEVICE_RETURN_ACK_STALE');
    expect((await call(host,{op:'return-ack',rowId:spec.id,text,acknowledged:'yes'})).status).toBe(400);
    // Undo.
    expect((await call(host,{op:'return-ack',rowId:spec.id,acknowledged:false})).body.acknowledgements).toEqual([]);
    expect((await call(host,{op:'return-check'})).body.returnCheck.acknowledgements).toEqual([]);
    expect(calls.resolve).toBe(0);
    // The record holds the row id, the sentence and a time — nothing else.
    const file=readFileSync(join(root,'.app-return-ack','device-backup','return-check.json'),'utf8');
    expect(JSON.parse(file)).toEqual({version:1,acknowledgements:[]});
  });

  test('반납 점검 (B): a detached-HEAD worktree with commits on no remote and a stash are found — refs/heads alone misses both',async()=>{
    const {repo,host}=hostFor('detached');
    const run=(...args:string[])=>{const r=Bun.spawnSync(['git',...args],{cwd:repo,env:{...process.env,GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@example.com',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@example.com'}});
      if(r.exitCode!==0)throw new Error(r.stderr.toString());return r.stdout.toString();};
    const clean=await call(host,{op:'return-check'});
    expect(clean.body.returnCheck.work.projects[0]).toMatchObject({detachedUnpushed:0,stashes:0});
    writeFileSync(join(repo,'stash-me.txt'),'x\n');run('add','stash-me.txt');run('stash','push','-m','kept here');
    const wt=join(repo,'..','detached-wt');run('worktree','add','--detach',wt);
    const wrun=(...args:string[])=>{const r=Bun.spawnSync(['git',...args],{cwd:wt,env:{...process.env,GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@example.com',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@example.com'}});if(r.exitCode!==0)throw new Error(r.stderr.toString());};
    wrun('commit','--allow-empty','-m','only on a detached HEAD');
    const found=await call(host,{op:'return-check'});
    expect(found.body.returnCheck.work.projects[0]).toMatchObject({detachedUnpushed:1,stashes:1});
    expect(JSON.stringify(found.body)).not.toContain(wt);
  });

  test('preview and plan show no absolute path, push URL or secret content; the run backs up hidden refs once',async()=>{
    const {repo,bare,host,calls}=hostFor('alpha');
    writeFileSync(join(repo,'.env'),`GITHUB_TOKEN=${FAKE_TOKEN}\n`);
    writeFileSync(join(repo,'notes.txt'),'work in progress\n');
    const before=repositoryFingerprint(repo);
    const preview=await call(host,{op:'preview'});
    expect(preview.status).toBe(200);
    const previewText=JSON.stringify(preview.body);
    expect(previewText).not.toContain(root);expect(previewText).not.toContain('file://');expect(previewText).not.toContain(FAKE_TOKEN);
    expect(preview.body.preview.items[0].ignoredSecretNames).toEqual(['.env']);
    expect(calls.resolve).toBe(0);// a preview never touches a remote

    const plan=await call(host,{op:'plan'});
    expect(plan.status).toBe(200);
    expect(plan.body.seat).toBe(deviceBackupSeat('device-for-tests'));expect(plan.body.seat).not.toContain('device-for-tests');
    expect(plan.body.items).toEqual([expect.objectContaining({action:'backup',wip:true,portId:'port-alpha'})]);
    expect(JSON.stringify(plan.body)).not.toContain(root);

    expect((await call(host,{op:'run',planId:plan.body.planId,planHash:'0'.repeat(64)})).body.code).toBe('DEVICE_BACKUP_PLAN_MISMATCH');
    const started=await call(host,{op:'run',planId:plan.body.planId,planHash:plan.body.planHash});
    expect(started.status).toBe(200);expect(started.body).toMatchObject({started:true,projectCount:1});
    // One plan, one run: the same confirmation cannot start a second backup.
    expect((await call(host,{op:'run',planId:plan.body.planId,planHash:plan.body.planHash})).body.code).toBe('DEVICE_BACKUP_PLAN_EXPIRED');
    await settle(host);

    const status=await call(host,{op:'status',backupId:started.body.backupId});
    expect(status.body).toMatchObject({running:false,interrupted:false,failure:null});
    expect(status.body.manifest.status).toBe('complete');
    expect(status.body.manifest.items[0].result.status).toBe('pushed');
    expect(JSON.stringify(status.body)).not.toContain(root);expect(JSON.stringify(status.body)).not.toContain(FAKE_TOKEN);
    const refs=git(bare,'for-each-ref','--format=%(refname)').split('\n');
    expect(refs.filter(r=>r.startsWith('refs/agentstoz/backup/'+plan.body.seat+'/')).length).toBe(2);// main + wip
    expect(refs.filter(r=>r.startsWith('refs/heads/'))).toEqual(['refs/heads/main']);
    expect(repositoryFingerprint(repo)).toEqual(before);

    const list=await call(host,{op:'list'});
    expect(list.body.running).toBeNull();expect(list.body.backups).toEqual([expect.objectContaining({backupId:started.body.backupId,status:'complete'})]);
  });

  test('past restore points can be paged by time across devices, including a timestamp tie',async()=>{
    const appDataDir=join(root,'.app-cumulative-history');
    const {host}=hostFor('cumulative-history',{appDataDir});
    const store=new DeviceBackupManifestStore(appDataDir);
    const dates=Array.from({length:23},(_,i)=>new Date(Date.UTC(2026,11,Math.min(i+1,22))).toISOString());
    const ids=dates.map((_,i)=>`00000000-0000-4000-8000-${i.toString(16).padStart(12,'0')}`);
    for(let i=0;i<dates.length;i++){
      const backupId=ids[i]!,createdAt=dates[i]!,seat=i%2===0?'device-one':'device-two';
      await store.create({version:1,backupId,sourceDeviceId:null,profileId:null,seat,platform:process.platform,appBuild:null,
        status:'complete',createdAt,finishedAt:createdAt,planHash:'0'.repeat(64),refPrefix:deviceBackupRefPrefix(seat,createdAt,backupId),
        roots:[],items:[],checklist:[]});
    }
    const first=await call(host,{op:'list'});
    expect(first.body.backups.map((item:{backupId:string})=>item.backupId)).toEqual(ids.slice(3).reverse());
    expect(first.body.backups.slice(0,2).map((item:{seat:string})=>item.seat)).toEqual(['device-one','device-two']);
    const older=await call(host,{op:'list',before:first.body.nextBefore});
    expect(older.body.backups.map((item:{backupId:string})=>item.backupId)).toEqual(ids.slice(0,3).reverse());
    expect(older.body.nextBefore).toBeNull();
    expect((await call(host,{op:'list',before:'../bad'})).status).toBe(400);
  });

  test('one backup at a time, plans expire after ten minutes, and a resend needs a resumed backup',async()=>{
    let release:()=>void=()=>{};const gate=new Promise<void>(r=>{release=r;});
    let clock=Date.parse('2026-12-06T00:00:00Z');
    const {host}=hostFor('beta',{withLease:async(_f,work)=>{await gate;return work();},now:()=>new Date(clock)});
    const first=await call(host,{op:'plan'}),second=await call(host,{op:'plan'});
    const started=await call(host,{op:'run',planId:first.body.planId,planHash:first.body.planHash});
    expect(started.status).toBe(200);
    const busy=await call(host,{op:'run',planId:second.body.planId,planHash:second.body.planHash});
    expect(busy.status).toBe(409);expect(busy.body.code).toBe('DEVICE_BACKUP_RUNNING');
    expect((await call(host,{op:'status',backupId:started.body.backupId})).body.running).toBe(true);
    release();await settle(host);

    const stale=await call(host,{op:'plan'});clock+=10*60_000+1;
    expect((await call(host,{op:'run',planId:stale.body.planId,planHash:stale.body.planHash})).body.code).toBe('DEVICE_BACKUP_PLAN_EXPIRED');

    const fresh=await call(host,{op:'plan'});
    const retryWithoutResume=await call(host,{op:'run',planId:fresh.body.planId,planHash:fresh.body.planHash,retryUnknownItemKeys:['a'.repeat(64)]});
    expect(retryWithoutResume.status).toBe(400);
    const notUnknown=await call(host,{op:'run',planId:fresh.body.planId,planHash:fresh.body.planHash,backupId:started.body.backupId,retryUnknownItemKeys:['a'.repeat(64)]});
    expect(notUnknown.status).toBe(400);
    // Resuming a finished backup with the same plan sends nothing new: the pushed item is skipped.
    const resumed=await call(host,{op:'run',planId:fresh.body.planId,planHash:fresh.body.planHash,backupId:started.body.backupId});
    expect(resumed.body).toMatchObject({backupId:started.body.backupId,started:true});await settle(host);
    expect((await call(host,{op:'status',backupId:started.body.backupId})).body.manifest.status).toBe('complete');
    expect((await call(host,{op:'status',backupId:'00000000-0000-4000-8000-000000000000'})).status).toBe(404);
  });

  test('the agent summary is read-only, names secret files only and points to the app screen',async()=>{
    const {repo,host,calls}=hostFor('gamma');
    writeFileSync(join(repo,'.env.local'),`OPENAI_API_KEY=sk-proj-${'x'.repeat(40)}\n`);
    const summary=await host.agentSummary();
    expect(summary.note).toContain('앱 화면');expect(summary.items[0]).toMatchObject({name:'gamma',remote:'file',ignoredSecretNames:['.env.local']});
    const text=JSON.stringify(summary);expect(text).not.toContain(root);expect(text).not.toContain('sk-proj-');expect(text).not.toMatch(/[0-9a-f]{40}/);
    expect(calls.resolve).toBe(0);
  });

  test('the MCP tool is a device-wide read with no arguments, and only the preview action exists for agents',()=>{
    const tool=AGENTSTOZ_USE_MCP_TOOLS.find(t=>t.name==='agentstoz_use_device_backup_preview')!;
    expect(tool.inputSchema).toEqual({type:'object',properties:{},additionalProperties:false});
    expect(tool.description).toContain('기기 백업·이식');expect(tool.description).toContain('never backs up');
    expect(agentsToZUseMcpActionForTool('agentstoz_use_device_backup_preview',{},'controller-id')).toEqual({action:'device-backup-preview',controllerPortId:'controller-id'});
    expect(()=>agentsToZUseMcpActionForTool('agentstoz_use_device_backup_preview',{op:'run'},'controller-id')).toThrow();
    expect(parseAgentsToZUseActionRequest({action:'device-backup-preview',controllerPortId:'controller-id'}).action).toBe('device-backup-preview');
    expect(()=>parseAgentsToZUseActionRequest({action:'device-backup-preview',controllerPortId:'controller-id',op:'run'})).toThrow();
    for(const action of ['device-backup-run','device-backup-plan','device-backup'])expect(()=>parseAgentsToZUseActionRequest({action,controllerPortId:'controller-id'})).toThrow();
    expect(AGENTSTOZ_USE_MCP_TOOLS.filter(t=>t.name.includes('backup')).map(t=>t.name)).toEqual(['agentstoz_use_device_backup_preview']);
  });

  test('the API server reaches plan and run only through the app-screen check, and agents only through the summary',()=>{
    const source=readFileSync(join(import.meta.dir,'..','api-server.ts'),'utf8');
    expect(source).toContain('if(url.pathname===DEVICE_BACKUP_PATH)return handleDeviceBackupRequest(req,deviceBackupHost,isRemoteControlManagementRequest(req,requestOrigin));');
    const action=source.slice(source.indexOf('if (request.action === "device-backup-preview")'));
    expect(action.slice(0,action.indexOf('\n        }'))).toContain('deviceBackupHost.agentSummary()');
    expect(source.match(/deviceBackupHost\.manage\(/g)).toBeNull();
    // Shutdown stops a running backup so its workspace lease is released before the sidecar exits (FB-4).
    const settle=source.slice(source.indexOf('const outcome = await settleLocalApiShutdown(['));
    expect(settle.slice(0,settle.indexOf(']);'))).toContain('deviceBackupHost.shutdown()');
  });

  test('a project the plan skips is recorded: the backup is partial and the checklist names it (FB-1)',async()=>{
    const carried=makeRepo(root,'carried',{remote:true}),local=makeRepo(root,'local-only');
    writeFileSync(join(local.repo,'draft.txt'),'only on this device\n');
    const host=createDeviceBackupHost({appDataDir:join(root,'.app-fb1'),platform:process.platform,appBuild:null,runner:async()=>runner,
      inventory:async()=>({projects:[{portId:'p-carried',name:'Carried',folderPath:carried.repo},{portId:'p-local',name:'LocalOnly',folderPath:local.repo}],roots:[{rootKey:'r1',name:'product',path:root}]}),
      withLease:async(_f,work)=>work(),resolveRemote:async(item,r)=>fileBackupRemote(r,item.repoRoot!,item.remote!.pushUrl!,'file'),
      device:async()=>({deviceId:'device-for-tests',profileId:null})});
    const plan=await call(host,{op:'plan'});
    expect(plan.body.items.map((i:{name:string;action:string;reason:string|null})=>[i.name,i.action,i.reason]).sort()).toEqual([['Carried','backup',null],['LocalOnly','skip','NO_REMOTE']]);
    const started=await call(host,{op:'run',planId:plan.body.planId,planHash:plan.body.planHash});
    expect(started.body.projectCount).toBe(1);
    await settle(host);
    const manifest=(await call(host,{op:'status',backupId:started.body.backupId})).body.manifest;
    expect(manifest.status).toBe('partial');
    expect(manifest.items.find((i:{name:string})=>i.name==='LocalOnly').result).toEqual({status:'skipped',code:'NO_REMOTE',verifiedAt:null});
    expect(manifest.items.find((i:{name:string})=>i.name==='Carried').result.status).toBe('pushed');
    expect(manifest.checklist.some((line:string)=>line.includes('LocalOnly'))).toBe(true);
    expect(JSON.stringify(manifest)).not.toContain(root);
  });

  test('shutting down mid-push kills git, releases the lease and leaves a resumable backup that sends nothing on its own (FB-3·FB-4·FB-11)',async()=>{
    let pushStarted:()=>void=()=>{};const inPush=new Promise<void>(r=>{pushStarted=r;});
    let pushChild:ChildProcess|undefined;
    // `git push` is replaced by a process that never finishes on its own: only the abort ends it.
    const hanging=((command:string,args:readonly string[],options:SpawnOptions)=>{
      if(args.includes('push')){pushStarted();return pushChild=spawn('/bin/sleep',['30'],options);}
      return spawn(command,[...args],options);
    }) as unknown as typeof spawn;
    const slow=new DeviceGitRunner(GIT,ensureEmptyHooksDir(join(root,'.hooks-hang')),{spawn:hanging});
    let held=0,released=0,pushes=0;
    const counting=(item:Parameters<DeviceBackupHostDeps['resolveRemote']>[0],r:DeviceGitRunner):DeviceBackupRemote=>{
      const inner=fileBackupRemote(r,item.repoRoot!,item.remote!.pushUrl!,'file');return {...inner,push:async specs=>{pushes++;return inner.push(specs);}};
    };
    const {repo,host}=hostFor('quitting',{runner:async()=>slow,resolveRemote:async(item,r)=>counting(item,r),
      withLease:async(_f,work)=>{held++;try{return await work();}finally{released++;}}});
    writeFileSync(join(repo,'notes.txt'),'work in progress\n');
    const plan=await call(host,{op:'plan'});
    const started=await call(host,{op:'run',planId:plan.body.planId,planHash:plan.body.planHash});
    await inPush;
    const t0=Date.now();await host.shutdown();
    expect(Date.now()-t0).toBeLessThan(5_000);
    expect(pushChild!.killed).toBe(true);
    expect([held,released]).toEqual([1,1]);
    const status=await call(host,{op:'status',backupId:started.body.backupId});
    expect(status.body).toMatchObject({running:false,interrupted:true});
    expect(status.body.manifest.status).toBe('running');
    expect(status.body.manifest.items.map((i:{result:{status:string}})=>i.result.status)).toEqual(['unknown']);
    // 「지난 백업」 says it stopped, not that it is still running.
    expect((await call(host,{op:'list'})).body.backups).toEqual([expect.objectContaining({backupId:started.body.backupId,status:'running',interrupted:true})]);
    const late=await call(host,{op:'plan'});
    expect((await call(host,{op:'run',planId:late.body.planId,planHash:late.body.planHash})).body.code).toBe('DEVICE_BACKUP_SHUTTING_DOWN');
    // After a restart, 「이어서 실행」 does not send the cut-off push again on its own.
    const restarted=createDeviceBackupHost({appDataDir:join(root,'.app-quitting'),platform:process.platform,appBuild:null,runner:async()=>runner,
      inventory:async()=>({projects:[{portId:'port-quitting',name:'quitting',folderPath:repo}],roots:[{rootKey:'r1',name:'product',path:root}]}),
      withLease:async(_f,work)=>work(),resolveRemote:async(item,r)=>counting(item,r),device:async()=>({deviceId:'device-for-tests',profileId:null})});
    const again=await call(restarted,{op:'plan'});
    expect(again.body.planHash).toBe(plan.body.planHash);
    const resumed=await call(restarted,{op:'run',planId:again.body.planId,planHash:again.body.planHash,backupId:started.body.backupId});
    expect(resumed.status).toBe(200);await settle(restarted);
    expect(pushes).toBe(1);
    const after=(await call(restarted,{op:'status',backupId:started.body.backupId})).body.manifest;
    expect(after.items[0].result.status).toBe('unknown');expect(after.status).toBe('partial');
  });
});
