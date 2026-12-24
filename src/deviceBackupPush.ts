import {highConfidenceSecretRule,hasForbiddenPushArgument} from './gitSafety';
import type {DeviceGitRunner} from './deviceGitRunner';

/**
 * 숨은 ref 백업 push (설계 §2.2 A안·§2.4·§2.5, 1a단계).
 *
 * Everything goes under `refs/agentstoz/backup/<seat>/<UTC>-<id8>/…`: never a branch or a tag, so a push does not
 * deploy and does not change what anyone sees as the repository's branches. A push never overwrites:
 * - no `+`, no `--force*`, no deleting refspec, no mirror/all/tags (asserted on the exact argv);
 * - before pushing, `ls-remote` reads the same refs: the same SHA is already done, a different SHA stops the repository,
 *   and a read that fails is a settled failure (nothing was sent);
 * - the caller records the item as `unknown` just before git starts sending, so a push cut off by an app quit resumes
 *   as unknown instead of being sent again;
 * - after pushing — whether git said yes, no or nothing — exactly one `ls-remote` decides. A ref that is not there is
 *   `unknown`, and nothing is sent again automatically.
 * The objects that would leave are scanned first: a high-confidence secret or a file over 95MB blocks that repository
 * only, and the report names the file and the rule, never its content.
 */
export const DEVICE_BACKUP_REF_ROOT='refs/agentstoz/backup/';
export const OUTGOING_FILE_LIMIT_BYTES=95*1024*1024;
const SCAN_TEXT_BYTES=2*1024*1024,SCAN_BATCH_BYTES=32*1024*1024,SCAN_MAX_OBJECTS=200_000,SCAN_MAX_TEXT_TOTAL=1024*1024*1024;
const SHA=/^[0-9a-f]{40,64}$/;
const SEAT=/^[a-z0-9][a-z0-9-]{0,39}$/;

export class DeviceBackupPushError extends Error {constructor(readonly code:string,message:string){super(message);this.name='DeviceBackupPushError';}}

/** `refs/agentstoz/backup/<seat>/<YYYYMMDDTHHMMSSZ>-<first 8 hex of backupId>` */
export function deviceBackupRefPrefix(seat:string,createdAt:string,backupId:string):string{
  if(!SEAT.test(seat))throw new DeviceBackupPushError('DEVICE_BACKUP_SEAT_INVALID','백업 자리 이름을 확인하세요.');
  const ms=Date.parse(createdAt);if(!Number.isFinite(ms))throw new DeviceBackupPushError('DEVICE_BACKUP_TIME_INVALID','백업 시각을 확인하세요.');
  const id8=backupId.replace(/-/g,'').slice(0,8).toLowerCase();
  if(!/^[0-9a-f]{8}$/.test(id8))throw new DeviceBackupPushError('DEVICE_BACKUP_ID_INVALID','백업 ID를 확인하세요.');
  const ts=new Date(ms).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
  return `${DEVICE_BACKUP_REF_ROOT}${seat}/${ts}-${id8}`;
}

/** A backup ref name: under the backup root, no revision syntax, no `..`, `@{`, `.lock` components. */
export function isDeviceBackupRef(ref:string):boolean{
  if(!ref.startsWith(DEVICE_BACKUP_REF_ROOT)||ref.length>1000)return false;
  if(/[\0-\x20\x7f~^:?*[\\]/.test(ref)||ref.includes('..')||ref.includes('@{')||ref.includes('//')||ref.endsWith('/')||ref.endsWith('.'))return false;
  return ref.split('/').every(part=>part.length>0&&!part.startsWith('.')&&!part.endsWith('.lock'));
}

/**
 * The only push shape a backup may send: `push --porcelain --no-verify <url> <sha>:<backup ref>...`.
 * Throws on anything else, before git runs.
 */
export function assertSafeBackupPushArgs(args:readonly string[]):void{
  const [push,porcelain,noVerify,url,...refspecs]=args;
  const ok=push==='push'&&porcelain==='--porcelain'&&noVerify==='--no-verify'&&typeof url==='string'&&/^(?:https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*\.git|file:\/\/\/.+)$/.test(url)
    &&refspecs.length>0&&refspecs.length<=1024&&!hasForbiddenPushArgument(args)
    &&refspecs.every(spec=>{const i=spec.indexOf(':');return i>0&&SHA.test(spec.slice(0,i))&&isDeviceBackupRef(spec.slice(i+1));});
  if(!ok)throw new DeviceBackupPushError('DEVICE_BACKUP_PUSH_UNSAFE','허용되지 않은 백업 push 형식입니다. 아무것도 보내지 않았습니다.');
}

/** A remote the backup may push to. Implementations never put a credential in argv or a URL. */
export interface DeviceBackupRemote {
  kind:'github'|'file';
  repoKey:string;
  visibility:'PRIVATE'|'PUBLIC'|'LOCAL'|null;
  repositoryId:string|null;
  /** Current SHAs of exactly these refs. null when the remote could not be read. */
  lsRemote(refs:readonly string[]):Promise<Map<string,string>|null>;
  /** `rejectedRefs`: refs the remote explicitly refused (porcelain `!`). Anything else unsettled is unknown. */
  push(refspecs:readonly string[]):Promise<{code:number|null;timedOut:boolean;rejectedRefs?:string[]}>;
}

const PUSH_MS=10*60_000,LS_REMOTE_MS=60_000;

function parseLsRemote(stdout:string,refs:readonly string[]):Map<string,string>{
  const wanted=new Set(refs),out=new Map<string,string>();
  for(const line of stdout.split('\n')){
    const [sha,ref]=line.trim().split('\t');
    if(sha&&ref&&wanted.has(ref)&&SHA.test(sha))out.set(ref,sha);
  }
  return out;
}

/** Refs a `push --porcelain` run reported as refused (`!\t<src>:<dst>\t…`). */
export function porcelainRejectedRefs(stdout:string):string[]{
  return stdout.split('\n').filter(line=>line.startsWith('!\t')).map(line=>line.split('\t')[1]??'').map(spec=>spec.slice(spec.indexOf(':')+1)).filter(isDeviceBackupRef);
}

/** Shared git transport for a reviewed push URL. `credential` is set only for the GitHub broker path. */
export function gitBackupTransport(runner:DeviceGitRunner,cwd:string,url:string,credential?:{config:string[];env:Record<string,string>}){
  return {
    async lsRemote(refs:readonly string[]){
      if(!refs.length)return new Map<string,string>();
      if(!refs.every(isDeviceBackupRef))throw new DeviceBackupPushError('DEVICE_BACKUP_REF_INVALID','백업 ref 이름을 확인하세요.');
      const r=await runner.text(['ls-remote',url,...refs],{cwd,network:'remote',timeoutMs:LS_REMOTE_MS,maxOutputBytes:16*1024*1024,config:credential?.config,credentialEnv:credential?.env});
      return r.code===0?parseLsRemote(r.stdout,refs):null;
    },
    async push(refspecs:readonly string[]){
      const args=['push','--porcelain','--no-verify',url,...refspecs];
      assertSafeBackupPushArgs(args);
      const r=await runner.run(args,{cwd,network:'remote',timeoutMs:PUSH_MS,maxOutputBytes:4*1024*1024,config:credential?.config,credentialEnv:credential?.env});
      return {code:r.code,timedOut:r.timedOut,rejectedRefs:porcelainRejectedRefs(r.stdout.toString('utf8'))};
    },
  };
}

/** A local bare repository (file://): an external disk, or the tests' stand-in for GitHub. */
export function fileBackupRemote(runner:DeviceGitRunner,cwd:string,pushUrl:string,repoKey:string):DeviceBackupRemote{
  if(!/^file:\/\/\/.+/.test(pushUrl))throw new DeviceBackupPushError('DEVICE_BACKUP_REMOTE_UNSUPPORTED','로컬 백업 저장소 주소를 확인하세요.');
  return {kind:'file',repoKey,visibility:'LOCAL',repositoryId:null,...gitBackupTransport(runner,cwd,pushUrl)};
}

/** What `PlatformGithubPush.backupAccess` hands the backup: the project's own account, never a substitute. */
export interface GithubBackupAccessLike {
  repository:string;repositoryId:string;visibility:'PRIVATE'|'PUBLIC';
  withCredential<T>(run:(credential:{config:string[];env:Record<string,string>})=>Promise<T>):Promise<T>;
}

/**
 * GitHub through the project's bound account. The URL is rebuilt from the reviewed `owner/repo` (no userinfo, no
 * rewrite: `backupAccess` refuses a repository whose config could redirect it), and every call re-checks the account
 * before git runs, with the token only in the child environment that `gh auth git-credential` reads.
 */
export function githubBackupRemote(runner:DeviceGitRunner,cwd:string,access:GithubBackupAccessLike):DeviceBackupRemote{
  if(!/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(access.repository))throw new DeviceBackupPushError('DEVICE_BACKUP_REMOTE_UNSUPPORTED','GitHub 저장소 이름을 확인하세요.');
  const url=`https://github.com/${access.repository}.git`;
  return {kind:'github',repoKey:'github.com/'+access.repository,visibility:access.visibility,repositoryId:access.repositoryId,
    lsRemote:refs=>access.withCredential(credential=>gitBackupTransport(runner,cwd,url,credential).lsRemote(refs)),
    push:refspecs=>access.withCredential(credential=>gitBackupTransport(runner,cwd,url,credential).push(refspecs))};
}

export type OutgoingScan=
  |{ok:true;objects:number}
  |{ok:false;code:'SECRET_DETECTED'|'OBJECT_TOO_LARGE';files:{path:string;reason:string}[]}
  |{ok:false;code:'SCAN_LIMIT'|'SCAN_FAILED';files:[]};

/**
 * Every object the tips carry that this repository does not already know a remote has (`--not --remotes`).
 * Over-scanning is safe; a scan that cannot finish blocks the push.
 */
export async function scanOutgoingObjects(runner:DeviceGitRunner,cwd:string,tips:readonly string[],options:{fileLimitBytes?:number;previousTips?:readonly string[];cloud?:boolean}={}):Promise<OutgoingScan>{
  if(!tips.length)return {ok:true,objects:0};
  if(!tips.every(t=>SHA.test(t)))throw new DeviceBackupPushError('DEVICE_BACKUP_SHA_INVALID','커밋 ID를 확인하세요.');
  const fileLimit=options.fileLimitBytes??OUTGOING_FILE_LIMIT_BYTES;
  const previous=options.previousTips;
  if(previous?.some(tip=>!SHA.test(tip)))throw new DeviceBackupPushError('DEVICE_BACKUP_SHA_INVALID','커밋 ID를 확인하세요.');
  const exclude=previous?previous.map(tip=>'^'+tip):['--not','--remotes'];
  const listed=await runner.text(['rev-list','--objects',...tips,...exclude],{cwd,timeoutMs:5*60_000,maxOutputBytes:128*1024*1024});
  if(listed.overflow)return {ok:false,code:'SCAN_LIMIT',files:[]};
  if(listed.code!==0)return {ok:false,code:'SCAN_FAILED',files:[]};
  const pathOf=new Map<string,string>();
  for(const line of listed.stdout.split('\n')){
    if(!line)continue;const space=line.indexOf(' ');
    const sha=space<0?line:line.slice(0,space);
    if(SHA.test(sha)&&!pathOf.has(sha))pathOf.set(sha,space<0?'':line.slice(space+1));
  }
  if(pathOf.size>SCAN_MAX_OBJECTS)return {ok:false,code:'SCAN_LIMIT',files:[]};
  if(!pathOf.size)return {ok:true,objects:0};
  const checked=await runner.text(['cat-file','--batch-check=%(objectname) %(objecttype) %(objectsize)'],{cwd,stdin:[...pathOf.keys()].join('\n')+'\n',timeoutMs:5*60_000,maxOutputBytes:64*1024*1024});
  if(checked.code!==0||checked.overflow)return {ok:false,code:'SCAN_FAILED',files:[]};
  const tooLarge:{path:string;reason:string}[]=[],readable:{sha:string;size:number}[]=[];
  for(const line of checked.stdout.split('\n')){
    const [sha,type,size]=line.split(' ');
    if(!sha||type!=='blob')continue;
    const bytes=Number(size);
    if(bytes>fileLimit)tooLarge.push({path:pathOf.get(sha)||sha.slice(0,12),reason:'over-95MB'});
    else if(bytes<=SCAN_TEXT_BYTES)readable.push({sha,size:bytes});
  }
  if(tooLarge.length)return {ok:false,code:'OBJECT_TOO_LARGE',files:dedupe(tooLarge)};
  // A cloud pack can safely contain many binary files. Count each candidate against the I/O budget,
  // and charge the text budget only for blobs actually passed to the secret scanner.
  const readLimit=options.cloud?6*1024**3:SCAN_MAX_TEXT_TOTAL;
  if(readable.reduce((s,b)=>s+b.size,0)>readLimit)return {ok:false,code:'SCAN_LIMIT',files:[]};
  const hits:{path:string;reason:string}[]=[];
  let textBytes=0;
  for(let start=0;start<readable.length;){
    let end=start,bytes=0;
    while(end<readable.length&&(end===start||bytes+readable[end]!.size<=SCAN_BATCH_BYTES)){bytes+=readable[end]!.size;end++;}
    const batch=readable.slice(start,end);start=end;
    const r=await runner.run(['cat-file','--batch'],{cwd,stdin:batch.map(b=>b.sha).join('\n')+'\n',timeoutMs:5*60_000,maxOutputBytes:bytes+batch.length*200+1024});
    if(r.code!==0||r.overflow)return {ok:false,code:'SCAN_FAILED',files:[]};
    let offset=0;const out=r.stdout;
    while(offset<out.length){
      const nl=out.indexOf(10,offset);if(nl<0)break;
      const [sha,,size]=out.subarray(offset,nl).toString('utf8').split(' ');
      const length=Number(size);if(!sha||!Number.isFinite(length))return {ok:false,code:'SCAN_FAILED',files:[]};
      const content=out.subarray(nl+1,nl+1+length);offset=nl+1+length+1;
      if(content.subarray(0,8000).includes(0))continue;// binary
      textBytes+=length;
      if(textBytes>SCAN_MAX_TEXT_TOTAL)return {ok:false,code:'SCAN_LIMIT',files:[]};
      const rule=highConfidenceSecretRule(content.toString('utf8'),{allowCredentialReferences:options.cloud});
      if(rule)hits.push({path:pathOf.get(sha)||sha.slice(0,12),reason:rule});
    }
  }
  return hits.length?{ok:false,code:'SECRET_DETECTED',files:dedupe(hits)}:{ok:true,objects:pathOf.size};
}
function dedupe(files:{path:string;reason:string}[]){
  const seen=new Set<string>();return files.filter(f=>{const k=f.path+'\0'+f.reason;if(seen.has(k))return false;seen.add(k);return true;}).slice(0,32);
}

export type PushOutcome=
  |{status:'pushed';code:null;verifiedAt:string;alreadyPresent:number}
  |{status:'failed';code:'REF_CONFLICT'|'PUSH_REJECTED'|'DEVICE_BACKUP_PUSH_UNSAFE'|'REMOTE_UNREADABLE';verifiedAt:string|null}
  |{status:'unknown';code:'PUSH_OUTCOME_UNKNOWN';verifiedAt:null};

/**
 * Push `refs` (ref → sha) without ever overwriting. One `ls-remote` before (conflict and idempotency), one push of
 * only what is missing, one `ls-remote` after. The `push` and `lsRemote` call counts are part of the contract.
 * `beforePush` runs once, right before git starts sending; if it throws, nothing is sent and the error propagates.
 */
export async function pushBackupRefs(remote:DeviceBackupRemote,refs:ReadonlyMap<string,string>,now:()=>Date=()=>new Date(),hooks:{beforePush?:()=>Promise<void>}={}):Promise<PushOutcome>{
  const names=[...refs.keys()];
  if(!names.every(isDeviceBackupRef)||![...refs.values()].every(s=>SHA.test(s)))return {status:'failed',code:'DEVICE_BACKUP_PUSH_UNSAFE',verifiedAt:null};
  // A read that throws (account changed, CLI missing) is the same as a read that failed.
  const read=async()=>{try{return await remote.lsRemote(names);}catch{return null;}};
  const before=await read();
  // Nothing was sent yet: a settled failure, retried by the next 「이어서 실행」 like any other.
  if(!before)return {status:'failed',code:'REMOTE_UNREADABLE',verifiedAt:null};
  for(const [ref,sha] of before)if(refs.get(ref)!==sha)return {status:'failed',code:'REF_CONFLICT',verifiedAt:now().toISOString()};
  const missing=names.filter(ref=>!before.has(ref));
  if(!missing.length)return {status:'pushed',code:null,verifiedAt:now().toISOString(),alreadyPresent:names.length};
  await hooks.beforePush?.();
  let rejected:string[]=[];
  try{rejected=(await remote.push(missing.map(ref=>`${refs.get(ref)}:${ref}`))).rejectedRefs??[];}
  catch(error){
    if(error instanceof DeviceBackupPushError&&error.code==='DEVICE_BACKUP_PUSH_UNSAFE')return {status:'failed',code:'DEVICE_BACKUP_PUSH_UNSAFE',verifiedAt:null};
    // Anything else after the push began: the server may have taken it. Read once below.
  }
  // Exit code 0 or not, timed out or not: one read decides. A nonzero exit can follow an accepted update.
  const after=await read();
  if(!after)return {status:'unknown',code:'PUSH_OUTCOME_UNKNOWN',verifiedAt:null};
  for(const ref of names){
    const seen=after.get(ref);
    if(seen!==undefined&&seen!==refs.get(ref))return {status:'failed',code:'REF_CONFLICT',verifiedAt:now().toISOString()};
  }
  const absent=names.filter(ref=>!after.has(ref));
  // Refused by the remote and confirmed absent: a settled failure. Absent without a refusal: unknown.
  if(absent.length&&absent.every(ref=>rejected.includes(ref)))return {status:'failed',code:'PUSH_REJECTED',verifiedAt:now().toISOString()};
  if(absent.length)return {status:'unknown',code:'PUSH_OUTCOME_UNKNOWN',verifiedAt:null};
  return {status:'pushed',code:null,verifiedAt:now().toISOString(),alreadyPresent:names.length-missing.length};
}
