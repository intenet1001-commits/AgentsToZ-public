import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {AgentDialogueHostError} from './agentDialogueHost';
import {COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR} from './communityControlFailureText';
import {TESTER_SHARD_KIND,TESTER_SHARD_MAX_CHECKS,TESTER_SHARD_MAX_DEVICES,TESTER_SHARD_PENDING_STATES,TESTER_SHARD_VERSION,TesterShardError,
  normalizeRepositoryUrl,normalizeTesterShardReceipt,testerShardCommit,testerShardProfile,testerShardRequestId,type TesterShardReceipt} from './testerShardProtocol';
import type {TesterGitResult,TesterShardHost} from './testerShardHost';

/**
 * The sending side of remote tester shards. A run is a stored plan: which device runs which checks of which commit.
 * The plan is written before anything is sent, so a retry with the same runId re-sends the same shards under the same
 * derived requestIds (each receiver answers a repeat with its existing receipt) and a wait needs nothing but the runId.
 * Each device's answer stays its own entry; the run's verdict is `passed` only when every planned check reported
 * `passed` — a device that did not answer, a blocked check or an unknown shard makes it `incomplete`, never a pass.
 */
export interface TesterShardDevice {endpointId:string;deviceId:string;displayName:string;kind?:string;lastSeenAt?:string|null}
export interface TesterShardPlanShard {target:string;deviceId:string;displayName:string;requestId:string;checks:string[]}
export interface TesterShardPlan {runId:string;portId:string;project:string;repository:string;commit:string;profile:string;createdAt:number;
  endpointIds:string[];includeThisMac:boolean;shards:TesterShardPlanShard[]}
export interface TesterShardFailure {code:string;error:string;outcome:'not-sent'|'answered'|'unknown'}
export interface TesterShardEntry {target:string;deviceId:string;displayName:string;requestId:string;checks:string[];receipt?:TesterShardReceipt;error?:TesterShardFailure}
export interface TesterShardPlanStore {get(runId:string):Promise<TesterShardPlan|null>;put(plan:TesterShardPlan):Promise<void>}
export interface TesterShardSenderDependencies {
  plans:TesterShardPlanStore;
  /** This Mac's registered project by its id (never a path the caller chose). */
  project(portId:string):Promise<{label:string;folder:string}>;
  git(args:string[],cwd:string,timeoutMs:number):Promise<TesterGitResult>;
  /** Last known duration of each check in seconds, for balancing; a missing one counts as a minute. */
  durations(folder:string):Promise<Map<string,number>>;
  devices():Promise<{inside:boolean;devices:TesterShardDevice[]}>;
  call(endpointId:string,request:Record<string,unknown>,timeoutMs:number):Promise<Record<string,unknown>>;
  local:Pick<TesterShardHost,'receiveLocal'>;
  now?:()=>number;
  sleep?:(ms:number)=>Promise<void>;
}
export const TESTER_SHARD_LOCAL_TARGET='this-mac';
const DEFAULT_SECONDS=60;
const CALL_FLOOR_MS=5000;
/** A receiver that predates tester shards answers an unknown kind with the community executor's fixed sentence. */
const OUTDATED_SENTENCE=COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR;

/** UUID v8 from sha256, distinct per device and stable across retries (the OPS fan-out's scheme, its own namespace). */
export function deriveTesterShardRequestId(runId:string,target:string):string{
  const hash=createHash('sha256').update(`agentstoz.tester-shard/v1\0${runId}\0${target}`).digest();
  hash[6]=(hash[6]!&0x0f)|0x80;hash[8]=(hash[8]!&0x3f)|0x80;
  const hex=hash.subarray(0,16).toString('hex');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20,32)}`;
}

/**
 * Longest-first onto the least-loaded device. Deterministic for the same durations and order, so the plan reads the
 * same in a test as in a run; it is stored anyway, because the durations change between runs.
 */
export function splitTesterChecks(checks:readonly string[],targets:number,durations:ReadonlyMap<string,number>):string[][]{
  if(targets<1)throw new TesterShardError('TESTER_SHARD_INVALID','검사를 맡길 기기를 하나 이상 고르세요.');
  const order=checks.map((id,index)=>({id,index,seconds:durations.get(id)??DEFAULT_SECONDS}))
    .sort((a,b)=>b.seconds-a.seconds||a.index-b.index);
  const shards=Array.from({length:targets},()=>({load:0,checks:[] as {id:string;index:number}[]}));
  for(const check of order){
    const shard=shards.reduce((best,s)=>s.load<best.load?s:best,shards[0]!);
    shard.load+=check.seconds;shard.checks.push(check);
  }
  // Inside a shard the manifest's own order is kept: a check's `needs` were written for that order.
  return shards.map(s=>s.checks.sort((a,b)=>a.index-b.index).map(c=>c.id));
}

const PENDING=new Set(TESTER_SHARD_PENDING_STATES);
export function testerShardVerdict(plan:TesterShardPlan,entries:readonly TesterShardEntry[]){
  let passed=0,failed=0,other=0,running=0;
  const notPassed:{device:string;check:string;state:string;reason?:string}[]=[];
  for(const entry of entries){
    const receipt=entry.receipt;
    if(receipt&&PENDING.has(receipt.state)){running++;continue;}
    for(const check of entry.checks){
      const result=receipt?.state==='completed'?receipt.results.find(r=>r.id===check):undefined;
      if(result?.state==='passed'){passed++;continue;}
      if(result?.state==='failed')failed++;else other++;
      notPassed.push({device:entry.displayName,check,state:result?.state??(receipt?.state??'no-answer'),...(result?.reason?{reason:result.reason}:receipt?.error?{reason:receipt.error.code}:entry.error?{reason:entry.error.code}:{})});
    }
  }
  const total=plan.shards.reduce((n,s)=>n+s.checks.length,0);
  const verdict=running>0?'running':failed>0?'failed':passed===total?'passed':'incomplete';
  return {verdict,total,passed,failed,notRun:other,runningShards:running,notPassed:notPassed.slice(0,64),waitAgain:running>0};
}

function failure(error:unknown):TesterShardFailure{
  const message=error instanceof Error?error.message:'테스트 실행 요청을 처리하지 못했습니다.';
  if(error instanceof TesterShardError){
    const outcome=error.code==='TESTER_SHARD_OUTCOME_UNKNOWN'?'unknown':error.code==='TESTER_SHARD_TARGET'?'not-sent':'answered';
    return {code:error.code,outcome,error:message};
  }
  if(error instanceof AgentDialogueHostError){
    const outcome=error.delivery??(['AGENT_DIALOGUE_CONTROL_TARGET_INVALID','AGENT_DIALOGUE_CONTROL_NOT_IN_COMMUNITY','AGENT_DIALOGUE_CONTROL_SOURCE_CHANGED'].includes(error.code)?'not-sent':'unknown');
    return {code:error.code,outcome,error:message+(outcome==='unknown'?' 같은 runId로 다시 확인하세요. 새 runId로 보내지 마세요.':'')};
  }
  return {code:'TESTER_SHARD_UNCONFIRMED',outcome:'unknown',error:message+' 같은 runId로 다시 확인하세요.'};
}
function receiverRefusal(error:unknown):TesterShardError{
  const message=typeof error==='string'&&error.trim()?error:'상대 Mac이 테스트 실행 요청을 처리하지 못했습니다.';
  if(message===OUTDATED_SENTENCE)return new TesterShardError('TESTER_SHARD_HOST_OUTDATED','상대 Mac의 AgentsToZ를 업데이트하세요. 지금 버전은 테스트 분할 실행을 받지 못합니다.');
  return new TesterShardError('TESTER_SHARD_REFUSED',message);
}

export function createTesterShardSender(deps:TesterShardSenderDependencies){
  const now=()=>(deps.now??Date.now)();
  const sleep=deps.sleep??(ms=>new Promise<void>(resolve=>setTimeout(resolve,ms)));
  const ask=async(shard:TesterShardPlanShard,plan:TesterShardPlan,op:'submit'|'status',timeoutMs:number):Promise<TesterShardReceipt>=>{
    const request={kind:TESTER_SHARD_KIND,op,requestId:shard.requestId,...(op==='submit'?{repository:plan.repository,commit:plan.commit,profile:plan.profile,checks:shard.checks}:{})};
    if(shard.target===TESTER_SHARD_LOCAL_TARGET)return deps.local.receiveLocal(request);
    const reply=await deps.call(shard.target,request,timeoutMs);
    if(reply.ok!==true)throw receiverRefusal(reply.error);
    const receipt=normalizeTesterShardReceipt((reply.body as any)?.receipt);
    if(receipt.requestId!==shard.requestId)throw new TesterShardError('TESTER_SHARD_OUTCOME_UNKNOWN','테스트 실행 응답의 요청 ID가 다릅니다.');
    return receipt;
  };
  const entry=(shard:TesterShardPlanShard)=>({target:shard.target,deviceId:shard.deviceId,displayName:shard.displayName,requestId:shard.requestId,checks:shard.checks});
  const submitAll=async(plan:TesterShardPlan)=>Promise.all(plan.shards.map(async(shard):Promise<TesterShardEntry>=>{
    try{return {...entry(shard),receipt:await ask(shard,plan,'submit',20_000)};}
    catch(error){return {...entry(shard),error:failure(error)};}
  }));
  const summary=(plan:TesterShardPlan,devices:TesterShardEntry[])=>({version:TESTER_SHARD_VERSION,runId:plan.runId,project:plan.project,
    commit:plan.commit,profile:plan.profile,devices,...testerShardVerdict(plan,devices)});

  async function plan(input:{runId:string;portId:string;endpointIds:string[];includeThisMac:boolean;commit?:string;profile:string}):Promise<TesterShardPlan>{
    const project=await deps.project(input.portId);
    const origin=await deps.git(['remote','get-url','origin'],project.folder,10_000);
    const repository=origin.code===0?normalizeRepositoryUrl(origin.stdout.trim()):null;
    if(!repository)throw new TesterShardError('TESTER_SHARD_INVALID','이 프로젝트에 다른 Mac이 가져올 수 있는 origin 저장소가 없습니다.');
    const head=input.commit??(await deps.git(['rev-parse','HEAD'],project.folder,10_000)).stdout.trim();
    const commit=testerShardCommit(head);
    const contains=await deps.git(['for-each-ref','--contains',commit,'--format=%(refname)','refs/remotes/origin'],project.folder,30_000);
    if(contains.code!==0||!contains.stdout.trim())
      throw new TesterShardError('TESTER_SHARD_NOT_PUSHED','이 커밋은 아직 origin에 없습니다. 푸시한 뒤 다시 실행하세요. 다른 Mac은 origin에 있는 커밋만 검사합니다.');
    const shown=await deps.git(['show',`${commit}:.agentstoz/maintainer.json`],project.folder,10_000);
    let manifest:any=null;try{manifest=shown.code===0?JSON.parse(shown.stdout):null;}catch{}
    const checks=manifest?.profiles?.[input.profile];
    if(!Array.isArray(checks)||!checks.length)throw new TesterShardError('TESTER_SHARD_INVALID',`이 커밋의 테스터 설정에 「${input.profile}」 프로필이 없습니다.`);
    const community=await deps.devices();
    if(!community.inside)throw new TesterShardError('TESTER_SHARD_TARGET','「커뮤니티 입장·승인」에서 커뮤니티에 입장하세요.');
    const devices=input.endpointIds.map(id=>community.devices.find(d=>d.endpointId===id));
    if(devices.some(d=>!d))throw new TesterShardError('TESTER_SHARD_TARGET','기기 목록에서 현재 참여한 상대 기기를 다시 선택하세요.');
    const targets=[...devices.map(d=>({target:d!.endpointId,deviceId:d!.deviceId,displayName:d!.displayName})),
      ...(input.includeThisMac?[{target:TESTER_SHARD_LOCAL_TARGET,deviceId:'',displayName:'이 Mac'}]:[])];
    const split=splitTesterChecks(checks.map(String),targets.length,await deps.durations(project.folder).catch(()=>new Map()));
    if(split.some(s=>s.length>TESTER_SHARD_MAX_CHECKS))
      throw new TesterShardError('TESTER_SHARD_INVALID',`한 기기에 ${TESTER_SHARD_MAX_CHECKS}개가 넘는 검사가 갑니다. 기기를 더 고르세요.`);
    return {runId:input.runId,portId:input.portId,project:project.label,repository,commit,profile:input.profile,createdAt:now(),
      endpointIds:input.endpointIds,includeThisMac:input.includeThisMac,
      shards:targets.map((t,i)=>({...t,requestId:deriveTesterShardRequestId(input.runId,t.target),checks:split[i]!})).filter(s=>s.checks.length>0)};
  }

  return {
    /** Plan (or reuse the stored plan of this runId) and send every shard once. */
    async run(value:{runId:unknown;portId:unknown;endpointIds?:unknown;includeThisMac?:unknown;commit?:unknown;profile?:unknown}){
      const runId=testerShardRequestId(value.runId);
      const endpointIds=value.endpointIds===undefined?[]:Array.isArray(value.endpointIds)?value.endpointIds.map(testerShardRequestId):null;
      if(!endpointIds||new Set(endpointIds).size!==endpointIds.length||endpointIds.length>TESTER_SHARD_MAX_DEVICES)
        throw new TesterShardError('TESTER_SHARD_INVALID',`기기는 서로 다른 ${TESTER_SHARD_MAX_DEVICES}대까지 고르세요.`);
      const includeThisMac=value.includeThisMac===true;
      if(!endpointIds.length&&!includeThisMac)throw new TesterShardError('TESTER_SHARD_INVALID','검사를 맡길 기기를 하나 이상 고르세요.');
      if(typeof value.portId!=='string'||!value.portId)throw new TesterShardError('TESTER_SHARD_INVALID','프로젝트를 고르세요.');
      const profile=testerShardProfile(value.profile??'quick');
      const commit=value.commit===undefined?undefined:testerShardCommit(value.commit);
      const stored=await deps.plans.get(runId);
      if(stored){
        const same=stored.portId===value.portId&&stored.profile===profile&&(commit===undefined||stored.commit===commit)
          &&stored.includeThisMac===includeThisMac&&stored.endpointIds.join(',')===endpointIds.join(',');
        if(!same)throw new TesterShardError('TESTER_SHARD_CONFLICT','같은 runId로 다른 실행을 보낼 수 없습니다. 이 실행의 결과는 wait_tester_shards로 확인하세요.');
        return summary(stored,await submitAll(stored));
      }
      const created=await plan({runId,portId:value.portId,endpointIds,includeThisMac,...(commit?{commit}:{}),profile});
      // Written before any send: a retry after an unknown outcome re-sends these exact shards, never a new split.
      await deps.plans.put(created);
      return summary(created,await submitAll(created));
    },
    /** Read every shard of the stored plan until all have finished or the deadline is near. Nothing is re-sent. */
    async wait(value:{runId:unknown;timeoutMs?:unknown}){
      const runId=testerShardRequestId(value.runId);
      const stored=await deps.plans.get(runId);
      if(!stored)throw new TesterShardError('TESTER_SHARD_NOT_FOUND','이 Mac에서 시작한 테스트 분할 실행을 찾지 못했습니다.');
      const timeoutMs=Number.isInteger(value.timeoutMs)&&Number(value.timeoutMs)>=0&&Number(value.timeoutMs)<=25_000?Number(value.timeoutMs):20_000;
      const until=now()+timeoutMs;
      const last=new Map<string,TesterShardEntry>();
      for(let round=0;;round++){
        await Promise.all(stored.shards.map(async shard=>{
          const previous=last.get(shard.target);
          if(previous?.receipt&&!PENDING.has(previous.receipt.state))return;
          try{last.set(shard.target,{...entry(shard),receipt:await ask(shard,stored,'status',Math.max(CALL_FLOOR_MS,Math.min(8000,until-now())))});}
          catch(error){
            // A read that timed out after an earlier answer leaves that answer current; anything else is this device's error.
            if(previous?.receipt&&(error as {code?:unknown})?.code==='AGENT_DIALOGUE_CONTROL_TIMEOUT')return;
            last.set(shard.target,{...entry(shard),error:failure(error)});
          }
        }));
        const pending=[...last.values()].some(e=>e.receipt&&PENDING.has(e.receipt.state));
        if(!pending||until-now()<CALL_FLOOR_MS+2000)break;
        await sleep(Math.min(round?3000:1500,until-now()-CALL_FLOOR_MS));
      }
      return summary(stored,stored.shards.map(s=>last.get(s.target)!));
    },
  };
}

/** The sender's plans: one small file, newest 64 kept. */
export function createTesterShardPlanFile(file:string):TesterShardPlanStore{
  const read=():TesterShardPlan[]=>{try{const v=JSON.parse(readFileSync(file,'utf8'));return Array.isArray(v?.plans)?v.plans:[];}catch{return [];}};
  return {
    async get(runId){return read().find(p=>p.runId===runId)??null;},
    async put(plan){
      const plans=[...read().filter(p=>p.runId!==plan.runId),plan].sort((a,b)=>a.createdAt-b.createdAt).slice(-64);
      mkdirSync(dirname(file),{recursive:true,mode:0o700});
      const temp=`${file}.${process.pid}.tmp`;writeFileSync(temp,JSON.stringify({version:1,plans}),{mode:0o600});renameSync(temp,file);
    },
  };
}
/** Durations from this project's own recent tester reports (newest first, first value wins). */
export async function testerCheckDurations(folder:string,limit=24):Promise<Map<string,number>>{
  const dir=join(folder,'.agentstoz/maintainer/runs'),out=new Map<string,number>();
  if(!existsSync(dir))return out;
  const runs=readdirSync(dir).filter(n=>/^\d{8}T\d{6}Z-[a-f0-9]{8}$/.test(n)).sort().reverse().slice(0,limit);
  for(const run of runs){
    try{
      const report=JSON.parse(readFileSync(join(dir,run,'report.json'),'utf8'));
      for(const c of report?.checks??[])if(typeof c?.id==='string'&&typeof c.durationSeconds==='number'&&!out.has(c.id))out.set(c.id,c.durationSeconds);
    }catch{}
  }
  return out;
}
