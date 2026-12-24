/**
 * Remote tester shards (2026-11-06 「영상(Herdr)의 원격 병렬 테스트를 차용 — 커뮤니티에 승인된 기기는 동의로 본다」).
 *
 * One Mac splits a project's tester profile across community Macs; each receiver runs its share of the project's own
 * manifest checks at one pushed commit, with no AI, and answers with each check's own verdict. The wire is a
 * community control row `{kind:'tester-shard', op:'submit'|'status', ...}` over the same authenticated channel as OPS
 * requests, so community membership (and the `agent.communicate` purpose the transport already requires) is the
 * consent — exactly like Workroom terminals since 2026-10-05. There is no extra per-project allowlist.
 *
 * What a sender can choose is bounded on purpose: a repository (matched to the receiver's own registered project by
 * its `origin` URL), a commit that must be reachable from the receiver's own `origin`, a profile and check IDs that
 * must exist in that commit's manifest. No path, command, environment or argument travels on the wire.
 */
export const TESTER_SHARD_KIND='tester-shard';
export const TESTER_SHARD_VERSION='tester-shard-v1';
/** A shard is at most this many checks; a bigger split asks for more devices or several runs. */
export const TESTER_SHARD_MAX_CHECKS=48;
/** One device at a time per run: the community's per-sender queue limit stays far away. */
export const TESTER_SHARD_MAX_DEVICES=8;
/** The end of each check's output that comes back (the full report stays on the receiver until its worktree is removed). */
export const TESTER_SHARD_TAIL_CHARS=1200;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMMIT=/^[0-9a-f]{40}$/;
/** The manifest's own id shape (lowercase words joined by hyphens), so nothing else can become an argv element. */
const CHECK_ID=/^[a-z0-9][a-z0-9-]{0,79}$/;
const REPOSITORY=/^[a-z0-9.-]+(?::[0-9]{1,5})?\/[a-z0-9._~/-]{1,200}$/;

export class TesterShardError extends Error {
  constructor(public code:string,message:string){super(message);this.name='TesterShardError';}
}

export type TesterShardState='queued'|'preparing'|'running'|'completed'|'failed'|'unknown';
export const TESTER_SHARD_PENDING_STATES:readonly TesterShardState[]=['queued','preparing','running'];
export type TesterCheckState='passed'|'failed'|'skipped'|'missingTool'|'blocked'|'interrupted'|'unknown';
export interface TesterShardCheckResult {id:string;state:TesterCheckState;reason?:string;durationSeconds?:number;exitCode?:number|null;tail?:string}
export interface TesterShardReceipt {
  version:typeof TESTER_SHARD_VERSION;
  requestId:string;
  state:TesterShardState;
  createdAt:number;
  updatedAt:number;
  /** The receiver's own label for the project it matched; never its path. */
  project?:string;
  commit:string;
  profile:string;
  checks:string[];
  /** One entry per check that finished, in the order run. */
  results:TesterShardCheckResult[];
  /** Why the shard could not run (state failed or unknown). */
  error?:{code:string;message:string};
}
export interface TesterShardSubmit {op:'submit';requestId:string;repository:string;commit:string;profile:string;checks:string[]}
export interface TesterShardStatus {op:'status';requestId:string}
export type TesterShardRequest=TesterShardSubmit|TesterShardStatus;

export function testerShardRequestId(value:unknown):string{
  if(typeof value!=='string'||!UUID.test(value))throw new TesterShardError('TESTER_SHARD_INVALID','요청 ID는 UUID여야 합니다.');
  return value.toLowerCase();
}
export function testerShardCommit(value:unknown):string{
  if(typeof value!=='string'||!COMMIT.test(value.toLowerCase()))throw new TesterShardError('TESTER_SHARD_INVALID','커밋은 40자리 SHA여야 합니다.');
  return value.toLowerCase();
}
export function testerCheckId(value:unknown):string{
  if(typeof value!=='string'||!CHECK_ID.test(value))throw new TesterShardError('TESTER_SHARD_INVALID','검사 ID 형식이 올바르지 않습니다.');
  return value;
}
export function testerShardChecks(value:unknown):string[]{
  if(!Array.isArray(value)||value.length<1||value.length>TESTER_SHARD_MAX_CHECKS)
    throw new TesterShardError('TESTER_SHARD_INVALID',`한 기기에 맡길 검사는 1~${TESTER_SHARD_MAX_CHECKS}개입니다.`);
  const checks=value.map(testerCheckId);
  if(new Set(checks).size!==checks.length)throw new TesterShardError('TESTER_SHARD_INVALID','같은 검사를 두 번 맡길 수 없습니다.');
  return checks;
}

/**
 * One spelling per repository, so the sender's and receiver's `origin` match whichever URL form each clone uses:
 * `git@github.com:Owner/Repo.git`, `ssh://git@github.com/Owner/Repo`, `https://user@github.com/Owner/Repo.git/`
 * all become `github.com/owner/repo`. Credentials, ports of scp-style URLs and the `.git` suffix are dropped.
 * Local paths and `file:` URLs are not repositories another Mac can share, so they normalize to null.
 */
export function normalizeRepositoryUrl(raw:unknown):string|null{
  if(typeof raw!=='string')return null;
  const text=raw.trim();if(!text||text.length>500)return null;
  let host='',path='';
  const scp=/^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)(.+)$/.exec(text);
  if(/^[a-z][a-z0-9+.-]*:\/\//i.test(text)){
    let url:URL;try{url=new URL(text);}catch{return null;}
    if(!['https:','http:','ssh:','git:'].includes(url.protocol))return null;
    host=url.host;path=url.pathname;
  }else if(scp){host=scp[1]!;path=scp[2]!;}
  else return null;
  path=path.replace(/\/+$/,'').replace(/\.git$/i,'').replace(/^\/+/,'');
  const value=`${host}/${path}`.toLowerCase();
  return REPOSITORY.test(value)&&!value.includes('..')?value:null;
}
export function testerShardRepository(value:unknown):string{
  const repository=typeof value==='string'&&REPOSITORY.test(value)&&!value.includes('..')?value:null;
  if(!repository)throw new TesterShardError('TESTER_SHARD_INVALID','저장소 주소를 확인하세요.');
  return repository;
}
export function testerShardProfile(value:unknown):string{
  if(typeof value!=='string'||!CHECK_ID.test(value))throw new TesterShardError('TESTER_SHARD_INVALID','테스터 프로필 이름을 확인하세요.');
  return value;
}

/** The receiver's parser: an unknown field is refused, so a later field can never be silently ignored by an old Mac. */
export function parseTesterShardRequest(value:unknown):TesterShardRequest{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new TesterShardError('TESTER_SHARD_INVALID','테스터 분할 요청 형식이 올바르지 않습니다.');
  const v=value as Record<string,unknown>;
  const allowed=v.op==='submit'?['kind','op','requestId','repository','commit','profile','checks']:v.op==='status'?['kind','op','requestId']:null;
  if(v.kind!==TESTER_SHARD_KIND||!allowed||Object.keys(v).some(k=>!allowed.includes(k)))
    throw new TesterShardError('TESTER_SHARD_INVALID','지원하지 않는 테스터 분할 요청입니다.');
  const requestId=testerShardRequestId(v.requestId);
  if(v.op==='status')return {op:'status',requestId};
  return {op:'submit',requestId,repository:testerShardRepository(v.repository),commit:testerShardCommit(v.commit),
    profile:testerShardProfile(v.profile),checks:testerShardChecks(v.checks)};
}

const CHECK_STATES=new Set<TesterCheckState>(['passed','failed','skipped','missingTool','blocked','interrupted','unknown']);
const STATES=new Set<TesterShardState>(['queued','preparing','running','completed','failed','unknown']);
const clip=(value:unknown,limit:number)=>typeof value==='string'?value.slice(0,limit):undefined;
/** The sender's parser of a receiver's answer: bounded, typed, and the request it answers must be the one asked. */
export function normalizeTesterShardReceipt(value:unknown):TesterShardReceipt{
  const v=value as Record<string,unknown>|null;
  if(!v||typeof v!=='object'||v.version!==TESTER_SHARD_VERSION||!STATES.has(v.state as TesterShardState))
    throw new TesterShardError('TESTER_SHARD_OUTCOME_UNKNOWN','상대 기기의 테스터 분할 응답을 읽지 못했습니다.');
  const results=Array.isArray(v.results)?v.results.slice(0,TESTER_SHARD_MAX_CHECKS).map(r=>{
    const row=r as Record<string,unknown>;
    return {id:testerCheckId(row.id),state:CHECK_STATES.has(row.state as TesterCheckState)?row.state as TesterCheckState:'unknown',
      ...(typeof row.reason==='string'?{reason:row.reason.slice(0,120)}:{}),
      ...(typeof row.durationSeconds==='number'&&Number.isFinite(row.durationSeconds)?{durationSeconds:row.durationSeconds}:{}),
      ...(typeof row.exitCode==='number'||row.exitCode===null?{exitCode:row.exitCode as number|null}:{}),
      ...(typeof row.tail==='string'?{tail:row.tail.slice(-TESTER_SHARD_TAIL_CHARS)}:{})};
  }):[];
  const error=v.error&&typeof v.error==='object'?{code:clip((v.error as any).code,80)??'TESTER_SHARD_FAILED',message:clip((v.error as any).message,500)??''}:undefined;
  return {version:TESTER_SHARD_VERSION,requestId:testerShardRequestId(v.requestId),state:v.state as TesterShardState,
    createdAt:Number(v.createdAt)||0,updatedAt:Number(v.updatedAt)||0,...(typeof v.project==='string'?{project:v.project.slice(0,120)}:{}),
    commit:testerShardCommit(v.commit),profile:testerShardProfile(v.profile),checks:testerShardChecks(v.checks),results,...(error?{error}:{})};
}
