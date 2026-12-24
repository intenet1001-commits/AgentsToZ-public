import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {existsSync,lstatSync,mkdirSync,realpathSync} from 'node:fs';
import {mkdir,mkdtemp,rename,rm} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {CLOUD_BACKUP_UUID,DeviceCloudBackupError,openDeviceCloudBackupKey,sealDeviceCloudBackupKey,type DeviceCloudBackupCatalog,type DeviceCloudRepository} from './deviceCloudBackupCrypto';
import {captureCloudProject,CLOUD_BACKUP_FILE_LIMIT_BYTES,readCloudProjectManifest,restoreCloudProject} from './deviceCloudBackupProject';
import type {CloudBackupPoint,DeviceCloudBackupRemote} from './deviceCloudGithub';
import type {DeviceBackupHostDeps} from './deviceBackupRoutes';
import {DeviceBackupManifestStore} from './deviceBackupManifest';
import {buildDeviceBackupPlan,runDeviceBackup} from './deviceBackupRun';
import {scanDeviceBackupPreview,type DeviceBackupScanItem} from './deviceBackupScan';
import {checkDeviceKeyBackupPassphrase,DeviceKeyBackupError} from './deviceKeyBackupCrypto';
import {readPrivateFileStrict,writePrivateFileAtomically} from './remoteControlHostVault';

type RemoteRunner=<T>(work:(remote:DeviceCloudBackupRemote)=>Promise<T>)=>Promise<T>;
interface CloudHostDeps{
  parent:Pick<DeviceBackupHostDeps,'appDataDir'|'inventory'|'runner'|'device'|'withLease'|'platform'|'appBuild'>;
  seat(deviceId:string|null):string;
  withDefaultRemote:RemoteRunner;
  withProjectRemote<T>(item:DeviceBackupScanItem,work:(remote:DeviceCloudBackupRemote,repository:string|null)=>Promise<T>):Promise<T>;
  roots():Promise<{id:string;name:string;path:string}[]>;
  defaultRoot:string;
  register(input:{name:string;folderPath:string;githubUrl:string|null}):Promise<unknown>;
}

interface CloudRow{name:string;repository:string|null;createdForBackup:boolean;status:'saved'|'skipped'|'failed'|'restored';reason?:string;addedBytes?:number;folder?:string;blockedPaths?:string[]}
interface CloudJob{id:string;kind:'backup'|'restore';createdAt:string;sourceDevice?:string;state:'running'|'done'|'failed';rows:CloudRow[];error?:string}
interface RestorePoint {id:string;createdAt:string;projects:{repo:DeviceCloudRepository;point:CloudBackupPoint}[]}
interface RestoreReview{
  id:string;catalog:DeviceCloudBackupCatalog;points:RestorePoint[];roots:{id:string;name:string;path:string}[];expires:number;
}
const bad=(message:string,status=400)=>new DeviceCloudBackupError('CLOUD_BACKUP_REQUEST',message,status);
const jobError=(e:unknown)=>e instanceof DeviceCloudBackupError||e instanceof DeviceKeyBackupError?e.message:'GitHub 백업 작업을 마치지 못했습니다.';
const HOUR=60*60_000;

function allocatedRepositories(prior:DeviceCloudRepository[],next:DeviceCloudRepository){
  const old=prior.find(row=>row.repositoryId===next.repositoryId);
  if(old&&(old.repository.toLowerCase()!==next.repository.toLowerCase()||old.createdForBackup!==next.createdForBackup))
    throw bad('이전에 기록한 GitHub 저장소의 정보가 바뀌었습니다.',409);
  return old?prior:[...prior,next];
}
function newRepositoryName(item:DeviceBackupScanItem){
  const slug=item.name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,48)||'project';
  return 'agentstoz-backup-'+slug+'-'+item.itemKey.slice(0,16);
}

export function createDeviceCloudBackupHost(deps:CloudHostDeps){
  const {parent}=deps;
  const folder=join(parent.appDataDir,'device-cloud-backup');
  const catalogPath=join(folder,'backup.atzbackup');
  const receiptPath=join(folder,'last-job.json');
  let active:{job:CloudJob;done:Promise<void>;controller:AbortController}|null=null;
  let preparing=false,closed=false;
  let review:RestoreReview|null=null;
  const invalidateReview=()=>{
    review?.catalog.key.fill(0);
    review=null;
  };
  let expire:ReturnType<typeof setTimeout>|null=null;
  const expireReview=()=>{
    if(expire)clearTimeout(expire);
    expire=null;
    invalidateReview();
  };
  const stored=()=>readPrivateFileStrict(catalogPath);
  const last=():CloudJob|null=>{
    const data=readPrivateFileStrict(receiptPath);
    if(!data)return null;
    try{return JSON.parse(data);}catch{return null;}
  };
  const record=(job:CloudJob)=>writePrivateFileAtomically(folder,receiptPath,JSON.stringify(job));
  const start=(kind:CloudJob['kind'],sourceDevice:string|undefined,work:(job:CloudJob,signal:AbortSignal)=>Promise<void>)=>{
    const job:CloudJob={id:randomUUID(),kind,sourceDevice,createdAt:new Date().toISOString(),state:'running',rows:[]};
    record(job);
    const controller=new AbortController();
    const done=Promise.resolve().then(()=>work(job,controller.signal)).then(()=>{
      job.state='done';
    }).catch(error=>{
      job.state='failed';job.error=jobError(error);
    }).finally(()=>{
      try{record(job);}finally{active=null;}
    });
    // A failed receipt write must never be an unhandled rejection.
    void done.catch(()=>{});
    active={job,done,controller};
    return {job};
  };
  async function runBackup(catalog:DeviceCloudBackupCatalog,password:string,provision:boolean,job:CloudJob,signal:AbortSignal){
    let root:string|undefined;
    try{
      const work=await mkdtemp(join(folder,'backup-'));
      root=work;
      const [plainRunner,inventory,device]=await Promise.all([parent.runner(),parent.inventory(),parent.device()]);
      const runner=plainRunner.withSignal(signal);
      const scanned=await scanDeviceBackupPreview(runner,inventory.projects,{roots:inventory.roots});
      const seat=deps.seat(device.deviceId);
      const plan=buildDeviceBackupPlan(scanned,seat,{cloud:true});
      const projects=new Map(inventory.projects.map(project=>[project.portId,project]));
      const rows=new Map<string,CloudRow>();
      const store=new DeviceBackupManifestStore(work);
      const persistCatalog=async()=>writePrivateFileAtomically(folder,catalogPath,await sealDeviceCloudBackupKey(catalog,password));
      const manifest=await runDeviceBackup({
        runner,store,roots:inventory.roots,scratchRoot:join(work,'snapshots'),withLease:parent.withLease,platform:parent.platform,appBuild:parent.appBuild,
        resolveRemote:async()=>({skip:'REMOTE_UNSUPPORTED'}),seat,deviceId:device.deviceId,profileId:null,signal,now:()=>new Date(job.createdAt),
        snapshotLimits:{fileBytes:CLOUD_BACKUP_FILE_LIMIT_BYTES,totalBytes:3*1024**3},
        captureCloud:({scan,item,refs})=>deps.withProjectRemote(scan,async(remote,repository)=>{
          signal.throwIfAborted();
          if(!repository&&!provision){
            const existingPrivate=catalog.repositories.find(row=>row.createdForBackup&&row.repository.split('/')[1]===newRepositoryName(scan));
            if(!existingPrivate)return {status:'skipped',code:'NO_GITHUB_REPOSITORY',verifiedAt:null};
          }
          const selectedRepository=repository?.toLowerCase();
          const prior=selectedRepository?catalog.repositories.find(row=>row.repository.toLowerCase()===selectedRepository):null;
          const created=catalog.repositories.find(row=>row.createdForBackup&&row.repository.split('/')[1]===newRepositoryName(scan));
          if(!repository&&created)repository=created.repository;
          const marker='AgentsToZ backup '+createHash('sha256').update(catalog.vaultId+'\0'+scan.itemKey).digest('hex');
          const pinned=prior??(!prior&&created&&repository===created.repository?created:null);
          const destination=repository?{repository,repositoryId:await remote.verify(repository,pinned?.repositoryId??null,true,signal,pinned?.createdForBackup),createdForBackup:pinned?.createdForBackup??false}
            :await remote.provision(newRepositoryName(scan),marker,signal);
          const next=allocatedRepositories(catalog.repositories,destination);
          if(next!==catalog.repositories){
            catalog.repositories=next;
            await persistCatalog();
          }
          const row:CloudRow={name:item.name,repository:destination.repository,createdForBackup:destination.createdForBackup,status:'failed'};
          rows.set(item.itemKey,row);
          const scratch=await mkdtemp(join(work,'project-'));
          try{
            const result=await captureCloudProject({remote,vault:{...destination,key:catalog.key,vaultId:catalog.vaultId},id:job.id,
              createdAt:job.createdAt,runner,item,folder:scan.repoRoot!,refs,scratch,signal});
            if(result.failure){
              row.reason=result.failure;row.blockedPaths=result.blockedPaths;
              return {status:'failed',code:result.failure,verifiedAt:null};
            }
            row.status='saved';row.addedBytes=result.addedBytes;
            if(result.partial.length)row.reason=result.partial.join(', ');
            if(result.blockedPaths?.length)row.blockedPaths=result.blockedPaths;
            return {status:'pushed',code:null,verifiedAt:new Date().toISOString()};
          }catch(error){row.reason=jobError(error);throw error;}
          finally{await rm(scratch,{recursive:true,force:true});}
        }),
        onItem:item=>{
          job.rows.push(rows.get(item.itemKey)??{name:item.name,repository:null,createdForBackup:false,
            status:item.result.status==='skipped'?'skipped':'failed',reason:item.result.code??undefined});
          record(job);
        },
      },{
        newBackupId:job.id,planHash:plan.planHash,
        projects:plan.items.filter(i=>i.action==='backup').map(i=>({project:projects.get(i.portId)!,wip:i.wip})),
        skipped:plan.items.filter(i=>i.action==='skip').map(i=>({project:projects.get(i.portId)!,reason:i.reason??'SCAN_FAILED'})),
      });
      signal.throwIfAborted();
      if(!manifest.items.some(i=>i.result.status==='pushed'))throw bad('이번에 저장한 프로젝트가 없습니다. 각 프로젝트의 결과를 확인하세요.',409);
    }finally{catalog.key.fill(0);if(root)await rm(root,{recursive:true,force:true});}
  }
  async function readPoints(catalog:DeviceCloudBackupCatalog){
    const points=new Map<string,RestorePoint>(),unavailable:string[]=[];
    // A private draft is only visible to the active GitHub login with the required repository access.
    await deps.withDefaultRemote(async remote=>{
      for(let i=0;i<catalog.repositories.length;i+=4){
        await Promise.all(catalog.repositories.slice(i,i+4).map(async repo=>{
          try{
            await remote.verify(repo.repository,repo.repositoryId,false,undefined,repo.createdForBackup);
            for(const point of await remote.points({...repo,key:catalog.key,vaultId:catalog.vaultId})){
              const step=points.get(point.id)??{id:point.id,createdAt:point.createdAt,projects:[]};
              if(step.createdAt!==point.createdAt)continue;
              step.projects.push({repo,point});
              points.set(point.id,step);
            }
          }catch{unavailable.push(repo.repository);}
        }));
      }
    });
    return {unavailable,points:[...points.values()].sort((a,b)=>b.createdAt.localeCompare(a.createdAt))};
  }

  async function runRestore(picked:RestoreReview,point:RestorePoint,rootPath:string,job:CloudJob,signal:AbortSignal){
    try{
      await mkdir(rootPath,{recursive:true,mode:0o700});
      const root=realpathSync(rootPath);
      const destination=join(root,'AgentsToZ-restore-'+point.createdAt.slice(0,10)+'-'+job.id.slice(0,8));
      await mkdir(destination,{mode:0o700});
      const runner=(await parent.runner()).withSignal(signal);
      for(const {repo,point:project} of point.projects){
        signal.throwIfAborted();
        const row:CloudRow={name:repo.repository,repository:repo.repository,createdForBackup:repo.createdForBackup,status:'failed'};
        const scratch=await mkdtemp(join(destination,'.restore-'));
        try{
          await deps.withDefaultRemote(async remote=>{
            await remote.verify(repo.repository,repo.repositoryId,false,signal,repo.createdForBackup);
            const vault={...repo,vaultId:picked.catalog.vaultId,key:picked.catalog.key};
            const info=await readCloudProjectManifest(remote,vault,project,scratch,signal);
            row.name=info.name;
            const staged=join(scratch,'project');
            const restored=await restoreCloudProject({remote,vault,point:project,runner,scratch,destination:staged,signal});
            let target=join(destination,info.folderName);
            if(existsSync(target))target=join(destination,info.folderName+'-'+project.projectKey.slice(0,8));
            const present=()=>{try{lstatSync(target);return true;}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}};
            if(present())throw bad('복원 폴더에 이미 항목이 있습니다.',409);
            await rename(staged,target);
            row.folder=target;
            await deps.register({name:info.name,folderPath:target,githubUrl:restored.origin?'https://github.com/'+restored.origin:null});
            row.status='restored';
            if(restored.partial.length)row.reason=restored.partial.join(', ');
          });
        }catch(error){row.reason=jobError(error);}
        finally{
          job.rows.push(row);record(job);
          await rm(scratch,{recursive:true,force:true});
        }
      }
      signal.throwIfAborted();
      if(!job.rows.some(row=>row.status==='restored'))throw bad('복원한 프로젝트가 없습니다. 각 프로젝트의 결과를 확인하세요.',409);
    }finally{picked.catalog.key.fill(0);}
  }

  async function manage(body:Record<string,unknown>){
    if(body.op==='cloud-status'){
      const recent=last();
      return {configured:!!stored(),job:active?.job??(recent?.state==='running'?{...recent,state:'failed',error:'앱 종료로 작업이 중단됐습니다.'}:recent)};
    }
    if(body.op==='cloud-file'){
      const text=stored();
      if(!text)throw bad('먼저 이 기기에서 GitHub 백업을 실행하세요.',404);
      return {text,fileName:'AgentsToZ-GitHub-Backup.atzbackup'};
    }
    if(closed||preparing||active)throw bad('이미 GitHub 백업 또는 복원이 진행 중입니다.',409);
    preparing=true;
    try{
      if(body.op==='cloud-backup'){
        const password=checkDeviceKeyBackupPassphrase(body.passphrase);
        const file=stored();
        if(file===null&&existsSync(catalogPath))throw bad('기존 백업 파일을 확인하지 못했습니다.',409);
        const catalog=file?await openDeviceCloudBackupKey(file,password):{vaultId:randomUUID(),
          sourceDevice:deps.seat((await parent.device()).deviceId),key:randomBytes(32),repositories:[]};
        try{
          if(!file)writePrivateFileAtomically(folder,catalogPath,await sealDeviceCloudBackupKey(catalog,password));
          return start('backup',catalog.sourceDevice,(job,signal)=>runBackup(catalog,password,body.provisionPrivate===true,job,signal));
        }catch(error){catalog.key.fill(0);throw error;}
      }
      if(body.op==='cloud-open'){
        expireReview();
        const catalog=await openDeviceCloudBackupKey(body.file,body.passphrase);
        try{
          const [result,roots]=await Promise.all([readPoints(catalog),deps.roots()]);
          if(!result.points.length)throw bad('이 파일에서 보이는 GitHub 백업이 없습니다. 백업에 접근할 수 있는 GitHub 계정인지 확인하세요.',404);
          const id=randomUUID();
          const destinations=roots.length?roots:[{id:'default',name:basename(deps.defaultRoot),path:deps.defaultRoot}];
          review={id,catalog,points:result.points,roots:destinations,expires:Date.now()+HOUR/4};
          expire=setTimeout(expireReview,HOUR/4);expire.unref?.();
          return {reviewId:id,sourceDevice:catalog.sourceDevice,points:result.points.map(p=>({id:p.id,createdAt:p.createdAt,count:p.projects.length})),
            roots:destinations.map(({id,name})=>({id,name})),unavailable:result.unavailable};
        }catch(error){catalog.key.fill(0);throw error;}
      }
      if(body.op==='cloud-restore'){
        const selected=review;
        if(!selected||selected.expires<=Date.now()||selected.id!==body.reviewId)throw bad('백업 파일을 비밀번호로 다시 여세요.',409);
        const point=selected.points.find(p=>p.id===body.pointId);
        const root=selected.roots.find(r=>r.id===body.rootId);
        if(!point||!root||typeof body.pointId!=='string'||!CLOUD_BACKUP_UUID.test(body.pointId))throw bad('백업 시각과 복원 위치를 확인하세요.');
        const job=start('restore',selected.catalog.sourceDevice,(job,signal)=>runRestore(selected,point,root.path,job,signal));
        if(expire)clearTimeout(expire);
        expire=null;review=null;
        return job;
      }
      throw bad('지원하지 않는 GitHub 백업 요청입니다.');
    }finally{preparing=false;}
  }

  return {manage,async shutdown(){closed=true;expireReview();active?.controller.abort();await active?.done;}};
}
