import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve,sep} from 'node:path';
import {TESTER_SHARD_VERSION,TESTER_SHARD_PENDING_STATES,TesterShardError,normalizeRepositoryUrl,parseTesterShardRequest,
  type TesterShardCheckResult,type TesterShardReceipt,type TesterShardSubmit} from './testerShardProtocol';

/**
 * The receiving side of remote tester shards (src/testerShardProtocol.ts). Admission is durable before the answer, the
 * work runs later in `tick()` (outside the community row's 25 s deadline), one shard at a time, and a shard that was
 * preparing or running when this sidecar stopped becomes `unknown` — it is never run a second time by itself.
 *
 * Everything the shard touches is chosen here, not by the sender: the registered project whose `origin` is the
 * requested repository, a detached worktree of that project under this host's own folder, the project's own runner and
 * manifest at the commit, and a clean environment without this sidecar's capability tokens.
 */
export interface TesterShardProject {targetId:string;label:string;folder:string}
export interface TesterShardOrigin {deviceId:string;endpointId:string;name:string}
export interface TesterGitResult {code:number|null;stdout:string;stderr:string}
export interface TesterShardHostDependencies {
  /** Ledger file (0600, atomic replace). */
  file:string;
  /** Detached worktrees live only under this folder; nothing outside it is ever removed. */
  workDir:string;
  /** Only the installed app's sidecar runs another Mac's shards (a source server shares the same app data). */
  enabled():boolean;
  peerActive(origin:TesterShardOrigin):Promise<boolean>;
  /** This Mac's registered projects (main checkouts only). */
  projects():Promise<TesterShardProject[]>;
  git(args:string[],cwd:string,timeoutMs:number):Promise<TesterGitResult>;
  /** Make the worktree runnable (dependencies) from the primary checkout; throws a sentence on failure. */
  prepare(input:{primary:string;worktree:string}):Promise<void>;
  /** Run one manifest check with the project's own runner; never throws for a failing check. */
  runCheck(input:{worktree:string;profile:string;check:string;runId:string}):Promise<TesterShardCheckResult>;
  removeTree(path:string):Promise<void>;
  now?:()=>number;
}
interface TesterShardRecord {id:string;origin:{deviceId:string;name:string;local:boolean};request:Omit<TesterShardSubmit,'op'>;receipt:TesterShardReceipt;worktree?:{path:string;primary:string}}
interface Ledger {version:1;records:TesterShardRecord[]}
export const TESTER_SHARD_MAX_PENDING=8;
export const TESTER_SHARD_MAX_PENDING_PER_SENDER=4;
const KEEP_RECORDS=128;
const RETENTION_MS=14*24*60*60_000;
const FETCH_TIMEOUT_MS=180_000;
const GIT_TIMEOUT_MS=30_000;
const INTERRUPTED={code:'TESTER_SHARD_INTERRUPTED',message:'받는 Mac의 AgentsToZ가 실행 중에 다시 시작되어 결과를 알 수 없습니다. 자동으로 다시 실행하지 않습니다.'};
const pending=(r:TesterShardRecord)=>TESTER_SHARD_PENDING_STATES.includes(r.receipt.state);
const sameRequest=(a:Omit<TesterShardSubmit,'op'>,b:Omit<TesterShardSubmit,'op'>)=>
  a.repository===b.repository&&a.commit===b.commit&&a.profile===b.profile&&a.checks.join('\n')===b.checks.join('\n');
const fail=(code:string,message:string)=>new TesterShardError(code,message);
/** The runner's run name: `YYYYMMDDTHHMMSSZ-<8 hex>`, so the receiver can read exactly the report it asked for. */
export function testerRunName(now:number,seed:string):string{
  const d=new Date(now),p=(n:number)=>String(n).padStart(2,'0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth()+1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z-${createHash('sha256').update(seed).digest('hex').slice(0,8)}`;
}

export class TesterShardHost {
  private loaded:Ledger|null=null;
  private busy=false;
  constructor(private deps:TesterShardHostDependencies){}
  /**
   * Read on first use, which only an enabled host reaches (receive, receiveLocal and tick check `enabled` first). A dev
   * api-server shares the installed app's data folder; reading and recovering at construction let it rewrite the app's
   * running shard as unknown in the shared file.
   */
  private get ledger():Ledger{
    if(this.loaded)return this.loaded;
    this.loaded=this.load();
    // A sidecar that stopped mid-shard cannot know what the runner did; say so instead of running it again.
    let changed=false;
    for(const r of this.loaded.records)if(r.receipt.state==='preparing'||r.receipt.state==='running'){
      r.receipt={...r.receipt,state:'unknown',updatedAt:this.now(),error:INTERRUPTED};changed=true;
    }
    if(changed)this.save();
    return this.loaded;
  }
  private now(){return (this.deps.now??Date.now)();}
  private load():Ledger{
    try{
      const value=JSON.parse(readFileSync(this.deps.file,'utf8'));
      if(value?.version===1&&Array.isArray(value.records))return {version:1,records:value.records};
    }catch{}
    return {version:1,records:[]};
  }
  private save(){
    mkdirSync(dirname(this.deps.file),{recursive:true,mode:0o700});
    const temp=`${this.deps.file}.${process.pid}.tmp`;
    writeFileSync(temp,JSON.stringify(this.ledger),{mode:0o600});renameSync(temp,this.deps.file);
  }
  private id(origin:{deviceId:string;local:boolean},requestId:string){
    return createHash('sha256').update(JSON.stringify([origin.local?'local':origin.deviceId,requestId])).digest('hex');
  }
  private update(record:TesterShardRecord,patch:Partial<TesterShardReceipt>){
    record.receipt={...record.receipt,...patch,updatedAt:this.now()};this.save();
  }
  hasWork(){return this.deps.enabled()&&this.ledger.records.some(pending);}

  /** Another community Mac's row. The authenticated sender is the transport's record, never the body. */
  async receive(value:unknown,origin:TesterShardOrigin):Promise<TesterShardReceipt>{
    if(!this.deps.enabled())throw fail('TESTER_SHARD_DISABLED','이 Mac의 AgentsToZ는 다른 기기의 테스트 실행을 받지 않습니다. 설치된 앱에서 다시 시도하세요.');
    if(!origin?.deviceId||!origin.endpointId)throw fail('TESTER_SHARD_ORIGIN','호출한 기기를 확인하지 못했습니다.');
    const request=parseTesterShardRequest(value);
    if(!await this.deps.peerActive(origin))throw fail('TESTER_SHARD_PERMISSION','현재 커뮤니티에 참여한 기기만 테스트 실행을 맡길 수 있습니다.');
    return this.admit(request,{deviceId:origin.deviceId,name:origin.name,local:false});
  }
  /** This Mac's own share of a run it started. Same ledger and rules, its own identity. */
  async receiveLocal(value:unknown):Promise<TesterShardReceipt>{
    if(!this.deps.enabled())throw fail('TESTER_SHARD_DISABLED','이 Mac의 AgentsToZ는 테스트 분할 실행을 받지 않습니다. 설치된 앱에서 다시 시도하세요.');
    return this.admit(parseTesterShardRequest(value),{deviceId:'local',name:'이 Mac',local:true});
  }
  private admit(request:ReturnType<typeof parseTesterShardRequest>,origin:TesterShardRecord['origin']):TesterShardReceipt{
    const id=this.id(origin,request.requestId);
    const previous=this.ledger.records.find(r=>r.id===id);
    if(previous){
      if(request.op==='submit'){const {op,...body}=request;if(!sameRequest(previous.request,body))throw fail('TESTER_SHARD_CONFLICT','같은 요청 ID에 다른 검사를 맡길 수 없습니다.');}
      return previous.receipt;
    }
    if(request.op==='status')throw fail('TESTER_SHARD_NOT_FOUND','이 Mac에서 접수한 테스트 실행을 찾지 못했습니다.');
    this.prune();
    const open=this.ledger.records.filter(pending);
    if(open.length>=TESTER_SHARD_MAX_PENDING||open.filter(r=>r.origin.deviceId===origin.deviceId&&r.origin.local===origin.local).length>=TESTER_SHARD_MAX_PENDING_PER_SENDER)
      throw fail('TESTER_SHARD_BUSY','받는 Mac에 기다리는 테스트 실행이 많습니다. 앞의 실행이 끝난 뒤 같은 요청 ID로 다시 보내세요.');
    const {op,...body}=request,now=this.now();
    const record:TesterShardRecord={id,origin,request:body,receipt:{version:TESTER_SHARD_VERSION,requestId:request.requestId,state:'queued',
      createdAt:now,updatedAt:now,commit:body.commit,profile:body.profile,checks:body.checks,results:[]}};
    this.ledger.records.push(record);this.save();
    return record.receipt;
  }
  /** Finished rows past retention go, oldest first, but an open row is never dropped. */
  private prune(){
    const now=this.now();
    let rows=this.ledger.records.filter(r=>pending(r)||now-r.receipt.updatedAt<RETENTION_MS);
    while(rows.length>KEEP_RECORDS){const index=rows.findIndex(r=>!pending(r));if(index<0)break;rows.splice(index,1);}
    this.ledger.records=rows;
  }

  /** One queued shard per call; the caller's timer keeps ticking while this runs, so `busy` guards re-entry. */
  async tick():Promise<void>{
    if(this.busy||!this.deps.enabled())return;
    const leftover=this.ledger.records.find(r=>r.worktree&&!pending(r));
    const record=this.ledger.records.find(r=>r.receipt.state==='queued');
    if(!leftover&&!record)return;
    this.busy=true;
    try{
      // A worktree left by a sidecar that stopped mid-shard is removed before anything new runs.
      if(leftover?.worktree){await this.removeWorktree(leftover.worktree.primary,leftover.worktree.path).catch(()=>{});delete leftover.worktree;this.save();}
      if(record)await this.execute(record);
    }finally{this.busy=false;}
  }
  private async execute(record:TesterShardRecord){
    const {repository,commit,profile,checks}=record.request;
    let primary:string|null=null,worktree:string|null=null;
    try{
      this.update(record,{state:'preparing'});
      const project=await this.match(repository);primary=project.folder;
      this.update(record,{project:project.label});
      const fetched=await this.deps.git(['fetch','--no-tags','--quiet','origin'],primary,FETCH_TIMEOUT_MS);
      if(fetched.code!==0)throw fail('TESTER_SHARD_FETCH_FAILED',`받는 Mac에서 origin을 가져오지 못했습니다: ${(fetched.stderr||fetched.stdout).trim().slice(0,200)||'git fetch 실패'}`);
      const contains=await this.deps.git(['for-each-ref','--contains',commit,'--format=%(refname)','refs/remotes/origin'],primary,GIT_TIMEOUT_MS);
      if(contains.code!==0||!contains.stdout.trim())
        throw fail('TESTER_SHARD_COMMIT_NOT_ON_ORIGIN','이 커밋은 받는 Mac의 origin에 없습니다. 먼저 푸시한 커밋만 다른 Mac에서 검사합니다.');
      await this.checkManifest(primary,commit,profile,checks);
      worktree=this.worktreePath(record);
      record.worktree={path:worktree,primary};this.save();
      await this.removeWorktree(primary,worktree);
      const added=await this.deps.git(['worktree','add','--detach',worktree,commit],primary,120_000);
      if(added.code!==0)throw fail('TESTER_SHARD_WORKTREE_FAILED',`검사용 작업 폴더를 만들지 못했습니다: ${added.stderr.trim().slice(0,200)}`);
      try{await this.deps.prepare({primary,worktree});}
      catch(error){throw fail('TESTER_SHARD_PREPARE_FAILED',`검사용 작업 폴더의 의존성을 준비하지 못했습니다: ${error instanceof Error?error.message.slice(0,300):'알 수 없는 오류'}`);}
      this.update(record,{state:'running'});
      const results:TesterShardCheckResult[]=[];
      for(const check of checks){
        const result=await this.deps.runCheck({worktree,profile,check,runId:testerRunName(this.now(),`${record.id}\0${check}`)});
        results.push(result);this.update(record,{results:[...results]});
      }
      this.update(record,{state:'completed'});
    }catch(error){
      const known=error instanceof TesterShardError;
      this.update(record,{state:'failed',error:{code:known?error.code:'TESTER_SHARD_FAILED',message:known?error.message:'테스트 실행을 준비하지 못했습니다.'}});
    }finally{
      if(primary&&worktree)await this.removeWorktree(primary,worktree).catch(()=>{});
      if(worktree){delete record.worktree;this.save();}
    }
  }
  private async match(repository:string):Promise<TesterShardProject>{
    const found:TesterShardProject[]=[];
    for(const project of await this.deps.projects()){
      const origin=await this.deps.git(['remote','get-url','origin'],project.folder,GIT_TIMEOUT_MS).catch(()=>null);
      if(origin?.code===0&&normalizeRepositoryUrl(origin.stdout.trim())===repository)found.push(project);
    }
    if(found.length===0)throw fail('TESTER_SHARD_PROJECT_NOT_FOUND','받는 Mac에 이 저장소를 origin으로 둔 등록 프로젝트가 없습니다. 그 Mac에서 프로젝트를 등록하세요.');
    if(found.length>1)throw fail('TESTER_SHARD_PROJECT_AMBIGUOUS',`받는 Mac에 같은 저장소의 등록 프로젝트가 여러 개입니다: ${found.map(p=>p.label).join(', ').slice(0,200)}`);
    return found[0]!;
  }
  private async checkManifest(primary:string,commit:string,profile:string,checks:string[]){
    const runner=await this.deps.git(['cat-file','-e',`${commit}:scripts/agentstoz-maintainer.py`],primary,GIT_TIMEOUT_MS);
    if(runner.code!==0)throw fail('TESTER_SHARD_RUNNER_MISSING','이 커밋에는 AgentsToZ 테스터 실행기가 없습니다.');
    const shown=await this.deps.git(['show',`${commit}:.agentstoz/maintainer.json`],primary,GIT_TIMEOUT_MS);
    let manifest:any=null;try{manifest=shown.code===0?JSON.parse(shown.stdout):null;}catch{}
    const selected=manifest?.profiles?.[profile];
    if(!Array.isArray(selected))throw fail('TESTER_SHARD_CHECK_UNKNOWN',`이 커밋의 테스터 설정에 「${profile}」 프로필이 없습니다.`);
    const missing=checks.filter(c=>!selected.includes(c));
    if(missing.length)throw fail('TESTER_SHARD_CHECK_UNKNOWN',`「${profile}」 프로필에 없는 검사입니다: ${missing.join(', ').slice(0,200)}`);
  }
  private worktreePath(record:TesterShardRecord){
    const path=resolve(join(this.deps.workDir,record.id.slice(0,24)));
    if(!path.startsWith(resolve(this.deps.workDir)+sep))throw fail('TESTER_SHARD_WORKTREE_FAILED','검사용 작업 폴더 위치를 확인하지 못했습니다.');
    return path;
  }
  /** Only a folder under this host's own work directory is ever removed. */
  private async removeWorktree(primary:string,worktree:string){
    if(!resolve(worktree).startsWith(resolve(this.deps.workDir)+sep))return;
    if(existsSync(worktree)){
      const removed=await this.deps.git(['worktree','remove','--force',worktree],primary,60_000).catch(()=>null);
      if(removed?.code!==0)await this.deps.removeTree(worktree);
    }
    await this.deps.git(['worktree','prune'],primary,GIT_TIMEOUT_MS).catch(()=>null);
  }
}
