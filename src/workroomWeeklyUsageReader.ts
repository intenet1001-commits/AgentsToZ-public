import {usageWindowFromFile,type UsageWindow} from './usageLimits';
import {lstatSync} from 'node:fs';
import {join} from 'node:path';
import {cliAccountId,HOST_CLI_ACCOUNT_ID} from './cliAccountProtocol';
import {readLocalMetadataFile} from './localMetadataFile';
import type {WeeklyBucket} from './weeklyUsage';

/** Host-only evidence for one currently running Claude PTY; never sent to a client. */
export interface WorkroomWeeklyUsageBinding {sessionId:string;accountId:string;providerSessionId:string;generation:string;startedAt:string;ownerPid:number;configDirectory:string}
export interface WorkroomWeeklyUsageResult {
  provider:'claude'|'agy';accountId:string;state:'ready'|'stale'|'waiting'|'unsupported';reason:string;
  buckets:WeeklyBucket[];checkedAt:string|null;
  /** Claude's five-hour window from the same observation (hook v6), for the phone's 사용량 tab only. */
  session?:UsageWindow|null;
  /** Host-only account reading provenance and an in-flight /usage fallback (not a status-line connection). */
  source?:'live'|'statusline';
  reportChecking?:boolean;
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const same=(a:WorkroomWeeklyUsageBinding,b:WorkroomWeeklyUsageBinding)=>a.sessionId===b.sessionId&&a.accountId===b.accountId&&a.providerSessionId===b.providerSessionId&&a.generation===b.generation&&a.startedAt===b.startedAt&&a.ownerPid===b.ownerPid&&a.configDirectory===b.configDirectory;
function privateDir(path:string){const s=lstatSync(path);return s.isDirectory()&&!s.isSymbolicLink()&&(process.platform==='win32'||s.uid===process.getuid?.()&&(s.mode&0o077)===0);}

/** Read-only, ephemeral: a dead PTY, sidecar restart or changed conversation immediately removes the proof. */
export class WorkroomWeeklyUsageReader {
  constructor(private readonly deps:{appDataDir:string;bindings:()=>WorkroomWeeklyUsageBinding[];connected:(binding:WorkroomWeeklyUsageBinding)=>boolean;now?:()=>number}){}
  status(provider:'claude'|'agy',accountId:string):WorkroomWeeklyUsageResult {
    if(!['claude','agy'].includes(provider)||!cliAccountId(accountId))throw Error('사용량 조회 계정을 확인하세요.');
    const empty=(state:'waiting'|'unsupported',reason:string):WorkroomWeeklyUsageResult=>({provider,accountId,state,reason,buckets:[],checkedAt:null});
    if(provider!=='claude')return empty('unsupported','이 계정의 워크룸별 사용량은 아직 확인할 수 없습니다.');
    const now=(this.deps.now??Date.now)();
    let bindings:WorkroomWeeklyUsageBinding[];
    try{bindings=this.deps.bindings().filter(b=>b.accountId===accountId&&uuid.test(b.sessionId)&&uuid.test(b.providerSessionId)&&uuid.test(b.generation)&&Number.isFinite(Date.parse(b.startedAt))&&this.deps.connected(b));}catch{return empty('waiting','워크룸 연결 상태를 확인하지 못했습니다.');}
    const root=join(this.deps.appDataDir,'weekly-usage'),dir=join(root,'workrooms');
    try{if(!privateDir(root)||!privateDir(dir))return empty('waiting','워크룸 사용량 관측을 기다리고 있습니다.');}catch{return empty('waiting','워크룸 사용량 관측을 기다리고 있습니다.');}
    const observations: Array<{binding:WorkroomWeeklyUsageBinding;at:number;checkedAt:string;buckets:WeeklyBucket[];session:UsageWindow|null}>=[];
    for(const binding of bindings){
      try{
        const path=join(dir,`${binding.sessionId}.${binding.generation}.json`),s=lstatSync(path);
        if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||process.platform!=='win32'&&(s.uid!==process.getuid?.()||(s.mode&0o077)!==0))continue;
        const text=readLocalMetadataFile(path,16384);if(!text)continue;
        const row=JSON.parse(text),at=Date.parse(row.checkedAt),started=Date.parse(binding.startedAt);
        if(!row||row.version!==1||row.sessionId!==binding.sessionId||row.providerSessionId!==binding.providerSessionId||row.generation!==binding.generation||row.ownerPid!==binding.ownerPid||!Number.isFinite(at)||at<started||at>now+60_000||!Array.isArray(row.buckets)||row.buckets.length!==1)continue;
        const b=row.buckets[0];
        if(!b||b.label!=='주간'||typeof b.remainingPercent!=='number'||!Number.isFinite(b.remainingPercent)||b.remainingPercent<0||b.remainingPercent>100||!(b.resetsAt===null||typeof b.resetsAt==='number'&&Number.isFinite(b.resetsAt)&&b.resetsAt>0))continue;
        if(b.resetsAt!==null&&b.resetsAt*1000<=now)continue;
        observations.push({binding,at,checkedAt:new Date(at).toISOString(),buckets:[{label:'주간',remainingPercent:b.remainingPercent,resetsAt:b.resetsAt}],session:usageWindowFromFile(row.session)});
      }catch{/* Missing, unsafe or malformed data cannot establish an observation. */}
    }
    observations.sort((a,b)=>b.at-a.at);
    // The session could have exited or changed conversations while reading the file.
    let current:WorkroomWeeklyUsageBinding[];try{current=this.deps.bindings();}catch{return empty('waiting','워크룸 연결 상태를 확인하지 못했습니다.');}
    let latest:typeof observations[number]|undefined;
    try{latest=observations.find(item=>current.some(binding=>same(binding,item.binding))&&this.deps.connected(item.binding));}catch{return empty('waiting','워크룸 연결 상태를 확인하지 못했습니다.');}
    if(!latest)return empty('waiting',accountId===HOST_CLI_ACCOUNT_ID?'이 Mac 원래 로그인으로 시작한 워크룸의 사용량 관측을 기다리고 있습니다.':'이 관리 프로필의 실행 중인 워크룸에서 사용량 관측을 기다리고 있습니다.');
    const state=now-latest.at>15*60_000?'stale':'ready';
    const scope=accountId===HOST_CLI_ACCOUNT_ID?'이 Mac 원래 로그인으로 시작한 워크룸':'이 관리 프로필의 워크룸';
    return {provider,accountId,state,reason:`${scope}에서 관측한 ${state==='stale'?'이전 값':'값'}입니다.`,buckets:latest.buckets,checkedAt:latest.checkedAt,session:latest.session};
  }
}
