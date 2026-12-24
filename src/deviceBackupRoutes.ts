import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {localManagedJson} from './localManagedJson';
import {DeviceGitError,type DeviceGitRunner} from './deviceGitRunner';
import {DeviceBackupManifestError,DeviceBackupManifestStore,type DeviceBackupManifest} from './deviceBackupManifest';
import type {DeviceBackupRemote} from './deviceBackupPush';
import {buildDeviceBackupPlan,DEVICE_BACKUP_PLAN_TTL_MS,runDeviceBackup,type DeviceBackupPlan} from './deviceBackupRun';
import {deviceBackupAgentSummary,deviceBackupPublicPreview,scanDeviceBackupPreview,type DeviceBackupPreview,type DeviceBackupProjectInput,type DeviceBackupRootInput,type DeviceBackupScanItem} from './deviceBackupScan';
import {WIP_FALLBACK_IDENTITY,type WipIdentity} from './deviceBackupSnapshot';
import {summarizeReturnWorkItems,type DeviceReturnCheckData} from './deviceReturnCheck';
import type {AppGeneratedOutput} from './appGeneratedChanges';
import {DeviceReturnAckError,DeviceReturnAckStore} from './deviceReturnAcknowledgements';
import {DeviceCloudBackupError} from './deviceCloudBackupCrypto';
import {DeviceKeyBackupError} from './deviceKeyBackupCrypto';
import {DeviceGithubSyncError,type createDeviceGithubSync} from './deviceGithubSync';

/**
 * 기기 백업·이식 (설계 §2.1·§2.5, 0–1a단계) — one local endpoint, `POST /api/device-backup` with an `op`:
 * - `preview`: what a backup would carry, read-only.
 * - `plan`: the same scan plus the person's exclusions, as a plan whose hash the screen shows. Ten minutes, then gone.
 * - `run`: start (or resume) the backup of exactly that plan. One backup at a time; it runs after the reply.
 * - `status` / `list`: the local manifests. A manifest still `running` with no run in this process is `interrupted`.
 * - `return-check`: 반납 점검 (src/deviceReturnCheck.ts) — the same scan's unbacked work, plus the long-term memories and the
 *   credential names/presence the host supplies, and the person's recorded acknowledgements. Read-only; never a value.
 * - `return-ack`: record or undo the person's tick on a 「decide」 key row (src/deviceReturnAcknowledgements.ts). Moves nothing.
 * `shutdown()` (app quit) kills the git in progress so the project's workspace lease is released before the sidecar exits.
 * Only the app screen reaches this route (`authorized` is the remote-control management check). AI agents get the
 * read-only `agentSummary` through the MCP tool, never `plan` or `run`.
 */
export const DEVICE_BACKUP_PATH='/api/device-backup';
const BODY_BYTES=64*1024,MAX_PLANS=64,MAX_FAILURES=16;
const KEY=/^[0-9a-f]{64}$/,UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class DeviceBackupHostError extends Error {constructor(readonly code:string,message:string,readonly status=400){super(message);this.name='DeviceBackupHostError';}}

export interface DeviceBackupInventory {projects:DeviceBackupProjectInput[];roots:DeviceBackupRootInput[]}
export interface DeviceBackupHostDeps {
  appDataDir:string;
  githubSync?:ReturnType<typeof createDeviceGithubSync>;
  cloud?:{manage(body:Record<string,unknown>):Promise<unknown>;shutdown():Promise<void>};
  /** Registered projects with a folder, and the workspace roots (for relative paths in the manifest). */
  inventory():Promise<DeviceBackupInventory>;
  runner():Promise<DeviceGitRunner>;
  isBusy?(folder:string):boolean;
  /** The project's workspace lease; a busy lease throws an error whose `code` is WORKSPACE_LEASE_BUSY. */
  withLease<T>(folder:string,work:()=>Promise<T>):Promise<T>;
  resolveRemote(item:DeviceBackupScanItem,runner:DeviceGitRunner):Promise<DeviceBackupRemote|{skip:string}>;
  /** The commit identity for snapshot commits. Default: the person's git user.name/email, else a fallback. */
  identity?(runner:DeviceGitRunner,cwd:string):Promise<WipIdentity>;
  device():Promise<{deviceId:string|null;profileId:string|null}>;
  platform:string;appBuild:number|null;
  now?():Date;
  /**
   * 반납 점검's other halves: long-term memory backup state and credential presence. Each is read on its own — one failing
   * shows only that half as unreadable (null), never the other. Absent → unreadable.
   */
  returnCheck?:{memories():Promise<DeviceReturnCheckData['memories']>;credentials():Promise<DeviceReturnCheckData['credentials']>};
  /** What this build writes into a project (src/appGeneratedChanges.ts): 반납 점검 proves from it which changes are the app's. */
  appGenerated?(folder:string):AppGeneratedOutput|null;
}

/** The ref seat for this device: a hash of its device ID, so a hidden ref never names the device. */
export function deviceBackupSeat(deviceId:string|null):string{
  return deviceId?`device-${createHash('sha256').update('agentstoz-device-backup-seat\0'+deviceId).digest('hex').slice(0,10)}`:'device-unknown';
}

function keyList(value:unknown,label:string):string[]{
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>256||!value.every(v=>typeof v==='string'&&KEY.test(v)))throw new DeviceBackupHostError('DEVICE_BACKUP_REQUEST_INVALID',`${label} 목록을 확인하세요.`);
  return [...new Set(value as string[])];
}
function object(value:unknown):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new DeviceBackupHostError('DEVICE_BACKUP_REQUEST_INVALID','요청 형식을 확인하세요.');
  return value as Record<string,unknown>;
}

interface StoredPlan {plan:DeviceBackupPlan;projects:Map<string,DeviceBackupProjectInput>;expiresAt:number}

export type DeviceBackupHost=ReturnType<typeof createDeviceBackupHost>;

export function createDeviceBackupHost(deps:DeviceBackupHostDeps){
  const store=new DeviceBackupManifestStore(deps.appDataDir);
  const acks=new DeviceReturnAckStore(deps.appDataDir,undefined,()=>(deps.now??(()=>new Date()))());
  const scratchRoot=join(deps.appDataDir,'device-backup','tmp');
  const now=deps.now??(()=>new Date());
  const plans=new Map<string,StoredPlan>();
  const failures=new Map<string,{code:string;message:string}>();
  let running:{backupId:string;done:Promise<void>;controller:AbortController}|null=null;
  let closed=false;
  let scanning:Promise<{preview:DeviceBackupPreview;inventory:DeviceBackupInventory}>|null=null;

  const identity=deps.identity??(async(runner:DeviceGitRunner,cwd:string):Promise<WipIdentity>=>{
    const p=await runner.personalIdentity(cwd);
    return p.name&&p.email?{name:p.name,email:p.email,source:'person'}:WIP_FALLBACK_IDENTITY;
  });

  /** One scan at a time: the screen and the MCP tool share an in-flight preview instead of starting two. */
  function scan(){
    scanning??=(async()=>{
      const [runner,inventory]=await Promise.all([deps.runner(),deps.inventory()]);
      const preview=await scanDeviceBackupPreview(runner,inventory.projects,{roots:inventory.roots,isBusy:deps.isBusy,now,appGenerated:deps.appGenerated});
      return {preview,inventory};
    })().finally(()=>{scanning=null;});
    return scanning;
  }
  function prune(){
    const t=now().getTime();
    for(const [id,p] of plans)if(p.expiresAt<=t)plans.delete(id);
  }
  function remember(backupId:string,error:unknown){
    failures.set(backupId,{code:(error as {code?:unknown})?.code&&typeof (error as {code:unknown}).code==='string'?(error as {code:string}).code:'DEVICE_BACKUP_FAILED',
      message:error instanceof DeviceBackupManifestError||error instanceof DeviceGitError?error.message:'백업을 끝내지 못했습니다. 기록을 확인하세요.'});
    while(failures.size>MAX_FAILURES)failures.delete(failures.keys().next().value!);
  }

  async function preview(){return {preview:deviceBackupPublicPreview((await scan()).preview)};}

  async function returnCheck():Promise<{returnCheck:DeviceReturnCheckData}>{
    const half=<T,>(read:(()=>Promise<T>)|undefined)=>read?read().catch(()=>null):Promise.resolve(null);
    const [{preview:scanned},memories,credentials]=await Promise.all([scan(),half(deps.returnCheck?.memories),half(deps.returnCheck?.credentials)]);
    return {returnCheck:{scannedAt:scanned.scannedAt,work:{projects:summarizeReturnWorkItems(scanned.items),truncated:scanned.truncated},
      memories:memories??null,credentials:credentials??null,acknowledgements:acks.read()}};
  }
  function returnAck(input:Record<string,unknown>){
    try{return {acknowledgements:acks.set({rowId:input.rowId,text:input.text,acknowledged:input.acknowledged})};}
    catch(error){
      if(error instanceof DeviceReturnAckError)throw new DeviceBackupHostError(error.code,error.message,error.code==='DEVICE_RETURN_ACK_WRITE_FAILED'?500:error.code==='DEVICE_RETURN_ACK_STALE'?409:400);
      throw error;
    }
  }

  async function plan(input:Record<string,unknown>){
    prune();
    if(plans.size>=MAX_PLANS)throw new DeviceBackupHostError('DEVICE_BACKUP_TOO_MANY_PLANS','백업 계획이 너무 많습니다. 잠시 후 다시 시도하세요.',429);
    const exclude=keyList(input.exclude,'제외할 프로젝트'),wipOff=keyList(input.wipOff,'작업 중 변경을 뺄 프로젝트');
    const [{preview:scanned,inventory},device]=await Promise.all([scan(),deps.device()]);
    const built=buildDeviceBackupPlan(scanned,deviceBackupSeat(device.deviceId),{exclude,wipOff});
    const planId=randomUUID(),expiresAt=now().getTime()+DEVICE_BACKUP_PLAN_TTL_MS;
    plans.set(planId,{plan:built,projects:new Map(inventory.projects.map(p=>[p.portId,p])),expiresAt});
    return {planId,planHash:built.planHash,seat:built.seat,expiresAt:new Date(expiresAt).toISOString(),items:built.items,preview:deviceBackupPublicPreview(scanned)};
  }

  async function run(input:Record<string,unknown>){
    prune();
    const planId=input.planId,planHash=input.planHash,resume=input.backupId;
    if(typeof planId!=='string'||!UUID.test(planId)||typeof planHash!=='string'||!KEY.test(planHash))throw new DeviceBackupHostError('DEVICE_BACKUP_REQUEST_INVALID','확인한 백업 계획이 필요합니다.');
    if(resume!==undefined&&(typeof resume!=='string'||!UUID.test(resume)))throw new DeviceBackupHostError('DEVICE_BACKUP_REQUEST_INVALID','이어서 실행할 백업 ID를 확인하세요.');
    const retry=keyList(input.retryUnknownItemKeys,'다시 보낼 프로젝트');
    const stored=plans.get(planId);
    if(!stored)throw new DeviceBackupHostError('DEVICE_BACKUP_PLAN_EXPIRED','백업 계획이 만료됐습니다. 미리보기를 다시 확인하세요.',409);
    if(stored.plan.planHash!==planHash)throw new DeviceBackupHostError('DEVICE_BACKUP_PLAN_MISMATCH','확인한 계획과 지금 계획이 다릅니다. 다시 확인하세요.',409);
    if(closed)throw new DeviceBackupHostError('DEVICE_BACKUP_SHUTTING_DOWN','앱이 꺼지는 중입니다. 다시 연 뒤 이어서 실행하세요.',503);
    if(running)throw new DeviceBackupHostError('DEVICE_BACKUP_RUNNING','다른 백업이 진행 중입니다. 끝난 뒤 다시 시도하세요.',409);
    if(resume){
      const existing=store.read(resume);
      if(!existing)throw new DeviceBackupHostError('DEVICE_BACKUP_NOT_FOUND','이어서 실행할 백업 기록이 없습니다.',404);
      if(existing.planHash!==planHash)throw new DeviceBackupHostError('DEVICE_BACKUP_PLAN_MISMATCH','이어서 실행할 백업의 계획이 지금과 다릅니다. 새 백업으로 시작하세요.',409);
      const unknown=new Set(existing.items.filter(i=>i.result.status==='unknown').map(i=>i.itemKey));
      if(!retry.every(k=>unknown.has(k)))throw new DeviceBackupHostError('DEVICE_BACKUP_REQUEST_INVALID','결과를 모르는 프로젝트만 다시 보낼 수 있습니다.');
    }else if(retry.length)throw new DeviceBackupHostError('DEVICE_BACKUP_REQUEST_INVALID','다시 보내기는 이전 백업을 이어서 실행할 때만 고를 수 있습니다.');
    const projects=stored.plan.items.filter(i=>i.action==='backup').flatMap(i=>{const project=stored.projects.get(i.portId);return project?[{project,wip:i.wip}]:[];});
    // The plan's skips go into the manifest too: a project left behind makes the backup partial.
    const skipped=stored.plan.items.filter(i=>i.action==='skip').flatMap(i=>{const project=stored.projects.get(i.portId);return project?[{project,reason:i.reason??'SCAN_FAILED'}]:[];});
    // One plan, one run: a second click cannot start the same backup twice.
    plans.delete(planId);
    const backupId=resume??randomUUID();
    const [runner,inventory,device]=await Promise.all([deps.runner(),deps.inventory(),deps.device()]);
    if(closed)throw new DeviceBackupHostError('DEVICE_BACKUP_SHUTTING_DOWN','앱이 꺼지는 중입니다. 다시 연 뒤 이어서 실행하세요.',503);
    if(running)throw new DeviceBackupHostError('DEVICE_BACKUP_RUNNING','다른 백업이 진행 중입니다. 끝난 뒤 다시 시도하세요.',409);
    // Every git of this run, the remote's included, stops when the app shuts down.
    const controller=new AbortController(),scoped=runner.withSignal(controller.signal);
    const done=runDeviceBackup({runner:scoped,store,scratchRoot,roots:inventory.roots,withLease:deps.withLease,
      resolveRemote:item=>deps.resolveRemote(item,scoped),identity:cwd=>identity(scoped,cwd),now,signal:controller.signal,
      seat:stored.plan.seat,profileId:device.profileId,deviceId:device.deviceId,platform:deps.platform,appBuild:deps.appBuild},
      {planHash,projects,skipped,...(resume?{backupId:resume,retryUnknownItemKeys:retry}:{newBackupId:backupId})})
      .then(()=>{failures.delete(backupId);},error=>{remember(backupId,error);})
      .finally(()=>{if(running?.backupId===backupId)running=null;});
    running={backupId,done,controller};
    return {backupId,started:true,projectCount:projects.length};
  }

  function status(input:Record<string,unknown>){
    const backupId=input.backupId;
    if(typeof backupId!=='string'||!UUID.test(backupId))throw new DeviceBackupHostError('DEVICE_BACKUP_REQUEST_INVALID','백업 ID를 확인하세요.');
    const manifest:DeviceBackupManifest|null=store.read(backupId),active=running?.backupId===backupId,failure=failures.get(backupId)??null;
    if(!manifest&&!active&&!failure)throw new DeviceBackupHostError('DEVICE_BACKUP_NOT_FOUND','백업 기록이 없습니다.',404);
    // A manifest still marked running with no run in this process was interrupted (the app quit): it can be resumed.
    return {manifest,running:active,interrupted:!!manifest&&manifest.status==='running'&&!active,failure};
  }

  async function manage(body:unknown){
    const input=object(body);
    if(typeof input.op==='string'&&input.op.startsWith('github-sync-')&&deps.githubSync){
      return await deps.githubSync.manage(input);
    }
    if(typeof input.op==='string'&&input.op.startsWith('cloud-')&&deps.cloud){
      return await deps.cloud.manage(input) as Record<string,unknown>;
    }
    switch(input.op){
      case 'preview':return preview();
      case 'return-check':return returnCheck();
      case 'return-ack':return returnAck(input);
      case 'plan':return plan(input);
      case 'run':return run(input);
      case 'status':return status(input);
      // A manifest left `running` by an earlier app run is interrupted, not in progress.
      case 'list':{
        const before=input.before;
        if(before!==undefined&&(typeof before!=='string'||!UUID.test(before)))throw new DeviceBackupHostError('DEVICE_BACKUP_ID_INVALID','백업 ID를 확인하세요.');
        const {backups,nextBefore}=store.listPage(20,before);
        return {backups:backups.map(b=>({...b,interrupted:b.status==='running'&&b.backupId!==running?.backupId})),nextBefore,running:running?.backupId??null};
      }
      default:throw new DeviceBackupHostError('DEVICE_BACKUP_REQUEST_INVALID','지원하지 않는 기기 백업 요청입니다.');
    }
  }

  return {
    manage,
    /** For the read-only MCP tool: counts and ignored secret file names only. */
    async agentSummary(){return deviceBackupAgentSummary((await scan()).preview);},
    /** Tests and shutdown: the backup in progress, if any. */
    current(){return running;},
    /** App quit: start no backup, kill the git in progress and wait for the run to leave its lease. */
    async shutdown(){
      closed=true;
      deps.githubSync?.shutdown();
      const current=running;
      current?.controller.abort();
      await Promise.all([current?.done,deps.cloud?.shutdown()]);
    },
  };
}

/** The route. `authorized` must be the app-screen management check; everything else is refused before parsing. */
export async function handleDeviceBackupRequest(request:Request,host:DeviceBackupHost,authorized:boolean):Promise<Response>{
  const headers={'Cache-Control':'private, no-store'};
  if(!authorized)return Response.json({success:false,code:'DEVICE_BACKUP_FORBIDDEN',error:'기기 백업은 AgentsToZ 앱 화면에서만 실행할 수 있습니다.'},{status:403,headers});
  let body:unknown;
  try{body=await localManagedJson(request,BODY_BYTES);}
  catch(error){return Response.json({success:false,code:'DEVICE_BACKUP_REQUEST_INVALID',error:error instanceof Error?error.message:'요청 형식을 확인하세요.'},{status:400,headers});}
  try{return Response.json({success:true,...await host.manage(body)},{headers});}
  catch(error){
    if(error instanceof DeviceBackupHostError||error instanceof DeviceGithubSyncError||error instanceof DeviceCloudBackupError||error instanceof DeviceKeyBackupError)return Response.json({success:false,code:error.code,error:error.message},{status:error.status,headers});
    if(error instanceof DeviceGitError||error instanceof DeviceBackupManifestError)return Response.json({success:false,code:error.code,error:error.message},{status:error.code==='DEVICE_GIT_UNAVAILABLE'?503:500,headers});
    // Anything else may carry a path or git output: the screen gets a fixed sentence.
    return Response.json({success:false,code:'DEVICE_BACKUP_FAILED',error:'기기 백업 요청을 처리하지 못했습니다.'},{status:500,headers});
  }
}
