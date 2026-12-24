import {summarizeWorktreeHygiene,type WorktreeBudgetState,type WorktreeHygieneEntry,type WorktreeHygieneSummary,
  type WorktreeObservation,type WorktreeRecommendation} from './worktreeHygiene';
import type {WorktreeCollection} from './projectGitRead';

/**
 * 「워크트리 정리 검토」 (src/WorktreeCleanupReview.tsx): which linked worktrees of one project may be cleaned up, and why the rest
 * may not. The server (`POST /api/git-worktree-review`) and the screen use the same rules from this file; the removal route
 * (`/api/git-worktree-remove`) checks them again right before it removes anything.
 *
 * The rule is fail-closed: unknown is never clean. A worktree is offered for cleanup only when its branch is merged into the
 * default branch, it has no changes, nothing runs in it, no other job holds it, nothing locked it, no registered project card
 * uses its folder, and it holds no ignored file other than rebuildable folders. `git worktree remove` deletes ignored files
 * (.env, local data) along with the folder, so those stay protected. Nothing here unlocks, forces or deletes recursively.
 * This module has no Node imports (the screen loads it).
 */
export const WORKTREE_REVIEW_PATH='/api/git-worktree-review';
export const WORKTREE_REMOVE_PATH='/api/git-worktree-remove';
/** The same bound as the read-only worktrees view (src/projectGitRead.ts). */
export const WORKTREE_REVIEW_MAX=120;
/**
 * The status reads after the collection share one budget (the collection keeps its own 30 seconds). Each read waits its turn on
 * the server's process-wide git queue, so a slow repository must not hold it for every other caller; rows past the budget stay
 * unread and protected.
 */
export const WORKTREE_REVIEW_STATUS_MS=30_000;
/** One status per worktree, with the user's own git (as the removal): changes and ignored paths (directories as one entry). */
export const WORKTREE_REVIEW_STATUS_ARGS:readonly string[]=['status','--porcelain=v1','-z','--untracked-files=all','--ignored=matching','--','.'];
/** Ignored paths that a build or install makes again; any other ignored path protects the worktree. */
export const REBUILDABLE_IGNORED_NAMES:ReadonlySet<string>=new Set([
  'node_modules','target','dist','build','out','.next','.nuxt','.output','.svelte-kit','.turbo','.cache','.parcel-cache','.vite',
  'coverage','__pycache__','.pytest_cache','.mypy_cache','.ruff_cache','.gradle','DerivedData','.venv','venv','.DS_Store','Thumbs.db',
]);
export const WORKTREE_IGNORED_SAMPLE=5;

/** Its own last name decides: `node_modules/` is rebuildable, `config/.env` is not. A folder of that name nested anywhere counts. */
export function rebuildableIgnoredPath(path:string):boolean{
  const name=path.replace(/\/+$/,'').split('/').pop()??'';
  return REBUILDABLE_IGNORED_NAMES.has(name);
}
/** `WORKTREE_REVIEW_STATUS_ARGS` output → whether anything changed, and the ignored paths that are not rebuildable. */
export function parseWorktreeReviewStatus(stdout:string):{dirty:boolean;ignored:string[]}{
  const entries=stdout.split('\0').filter(entry=>entry.length>0);
  const ignored:string[]=[];let dirty=false;
  for(const entry of entries){
    if(entry.startsWith('!! ')){const path=entry.slice(3);if(path&&!rebuildableIgnoredPath(path))ignored.push(path);}
    // A rename's second field (its old path) has no status prefix; it only ever follows a change, so counting it is harmless.
    else dirty=true;
  }
  return {dirty,ignored};
}

export type WorktreeProtection='primary'|'project-folder'|'registered-project'|'locked'|'running'|'lease'|'use-unknown'|'dirty'|'ignored'|'unknown';
export const WORKTREE_PROTECTION_LABEL:Record<WorktreeProtection,string>={
  primary:'주 워크트리','project-folder':'이 프로젝트 폴더','registered-project':'등록된 프로젝트 폴더',locked:'잠김',running:'실행 중',lease:'다른 작업이 사용 중','use-unknown':'사용 여부를 확인하지 못함',
  dirty:'변경 있음',ignored:'무시된 파일 있음(.env 등)',unknown:'상태를 읽지 못함',
};
export type WorktreeReviewGroup='removable'|'prune'|'decide'|'review'|'active'|'protected';
export const WORKTREE_REVIEW_GROUPS:readonly WorktreeReviewGroup[]=['removable','prune','decide','review','active','protected'];
export const WORKTREE_REVIEW_GROUP_LABEL:Record<WorktreeReviewGroup,string>={
  removable:'정리 가능 · 머지됨·변경 없음',prune:'폴더 없음 · 기록만 정리',decide:'결정 필요 · 7일 이상 조용함',
  review:'확인 필요 · 3일 이상 조용함',active:'작업 중',protected:'보호됨',
};

export interface WorktreeReviewEvidence {
  /** The user's own `git status` (the one the removal repeats); null when it could not be read. */
  dirty:boolean|null;
  /** Ignored paths that are not rebuildable; null when they could not be read. */
  ignored:string[]|null;
  /** What runs in it right now (a Workroom session, an open AI session, a server). */
  inUse:string[];
  /** False when running programs could not be checked: then it is protected. */
  useChecked:boolean;
  /** A workspace lock on this folder is held (or could not be read). */
  lease:boolean;
  primary?:boolean;
  /** The registered folder being reviewed is this worktree (or inside it): removing it would remove the project itself. */
  projectFolder?:boolean;
  /** Another registered project card's folder is this worktree (or inside it): only the worktree panel's 「삭제」 cleans its card. */
  registered?:boolean;
}
export interface WorktreeReviewRow {
  path:string;name:string;branch:string|null;head:string|null;detached:boolean;
  recommendation:WorktreeRecommendation;idleDays:number|null;uniqueCommits:number|null;lastActivityAt:string|null;
  dirty:boolean|null;locked:boolean;missing:boolean;
  protections:WorktreeProtection[];inUse:string[];ignoredSample:string[];ignoredCount:number;
  group:WorktreeReviewGroup;removable:boolean;
}

export function worktreeReviewProtections(entry:Pick<WorktreeHygieneEntry,'missing'|'locked'|'recommendation'>,evidence:WorktreeReviewEvidence):WorktreeProtection[]{
  const out:WorktreeProtection[]=[];
  if(evidence.primary)out.push('primary');
  if(evidence.projectFolder)out.push('project-folder');
  if(entry.locked)out.push('locked');
  // A folder that is gone holds no files and runs nothing; only its record is left to prune.
  if(entry.missing)return out;
  if(evidence.registered&&!evidence.projectFolder)out.push('registered-project');
  if(evidence.inUse.length)out.push('running');
  if(!evidence.useChecked)out.push('use-unknown');
  if(evidence.lease)out.push('lease');
  if(evidence.dirty===true)out.push('dirty');
  if(evidence.ignored&&evidence.ignored.length)out.push('ignored');
  if(evidence.dirty===null||evidence.ignored===null||entry.recommendation==='unknown')out.push('unknown');
  return out;
}

export function worktreeReviewGroup(entry:Pick<WorktreeHygieneEntry,'missing'|'recommendation'>,protections:readonly WorktreeProtection[]):WorktreeReviewGroup{
  if(protections.length)return 'protected';
  if(entry.missing)return 'prune';
  if(entry.recommendation==='remove-merged')return 'removable';
  if(entry.recommendation==='decide-stale')return 'decide';
  if(entry.recommendation==='review-idle')return 'review';
  if(entry.recommendation==='active')return 'active';
  return 'protected';
}

export function classifyWorktreeReviewRow(input:{path:string;head:string|null;entry:WorktreeHygieneEntry;evidence:WorktreeReviewEvidence}):WorktreeReviewRow{
  const {entry,evidence}=input;
  const protections=worktreeReviewProtections(entry,evidence);
  // 'remove-merged' was decided on the user's status; a protection always wins over it.
  const group=worktreeReviewGroup(entry,protections);
  const ignored=entry.missing?[]:evidence.ignored??[];
  return {path:input.path,name:entry.name,branch:entry.branch,head:input.head,detached:entry.detached,
    recommendation:entry.recommendation,idleDays:entry.idleDays,uniqueCommits:entry.uniqueCommits,lastActivityAt:entry.lastActivityAt,
    dirty:entry.missing?null:evidence.dirty,locked:entry.locked,missing:entry.missing,
    protections,inUse:entry.missing?[]:[...evidence.inUse],ignoredSample:ignored.slice(0,WORKTREE_IGNORED_SAMPLE),ignoredCount:ignored.length,
    group,removable:group==='removable'||group==='prune'};
}

export interface WorktreeReview {
  defaultBranch:string|null;defaultReliable:boolean;
  summary:{linked:number;limits:WorktreeHygieneSummary['limits'];state:WorktreeBudgetState;mayCreateNew:boolean};
  rows:WorktreeReviewRow[];
  /** More linked worktrees than WORKTREE_REVIEW_MAX: the rest are not shown and never offered. */
  listTruncated:boolean;
  useChecked:boolean;
  checkedAt:string;
}
export interface WorktreeReviewDependencies {
  collect(root:string):Promise<WorktreeCollection>;
  status(path:string):Promise<{ok:boolean;stdout:string}>;
  /** What runs in these worktrees, and which of them are a registered project card's folder (`registered`). */
  inUse(paths:readonly string[]):Promise<{byPath:ReadonlyMap<string,readonly string[]>;complete:boolean;registered:ReadonlySet<string>}>;
  leaseHeld(path:string):boolean;
  now?():number;
  /** The screen gave up (its own timeout or the person's 「중지」): the rows not read yet stay protected. */
  signal?:AbortSignal;
}
export type WorktreeReviewResult={ok:true;review:WorktreeReview}|{ok:false;code:'WORKTREE_LIST_FAILED';error:string};
export const WORKTREE_REVIEW_READ_FAILED='워크트리 상태를 읽지 못했습니다 — 아무것도 지우지 않았습니다';

/** Reads only. Every failure of a single source protects the worktrees it covers instead of failing the whole review. */
export async function reviewWorktrees(root:string,deps:WorktreeReviewDependencies):Promise<WorktreeReviewResult>{
  const now=deps.now??Date.now;
  const collected=await deps.collect(root);
  if(!collected.ok)return {ok:false,code:'WORKTREE_LIST_FAILED',error:WORKTREE_REVIEW_READ_FAILED};
  const considered=collected.rows.slice(0,WORKTREE_REVIEW_MAX);
  // A registered project can itself be a linked worktree of a larger checkout; that row is the project, never a cleanup candidate.
  const reviewed=root.replace(/\/+$/,'');
  const ownFolder=(path:string)=>{const p=path.replace(/\/+$/,'');return reviewed===p||reviewed.startsWith(p+'/');};
  const present=considered.filter(row=>!row.observation.missing);
  let use:{byPath:ReadonlyMap<string,readonly string[]>;complete:boolean;registered:ReadonlySet<string>};
  try{use=await deps.inUse(present.map(row=>row.path));}catch{use={byPath:new Map(),complete:false,registered:new Set()};}
  const evidence=new Map<string,WorktreeReviewEvidence>();
  const statusDeadline=now()+WORKTREE_REVIEW_STATUS_MS;
  for(const row of present){
    let status:{dirty:boolean;ignored:string[]}|null=null;
    // Past the budget, or nobody waits for the answer any more: left unread, so protected.
    if(now()<statusDeadline&&!deps.signal?.aborted){
      try{const read=await deps.status(row.path);if(read.ok)status=parseWorktreeReviewStatus(read.stdout);}catch{status=null;}
    }
    let lease=true;try{lease=deps.leaseHeld(row.path);}catch{lease=true;}
    evidence.set(row.path,{dirty:status?status.dirty:null,ignored:status?status.ignored:null,inUse:[...(use.byPath.get(row.path)??[])],useChecked:use.complete,lease,
      projectFolder:ownFolder(row.path),registered:use.registered.has(row.path)});
  }
  // The user's status is the one the removal repeats, so it replaces the locked-down read's answer before the recommendation.
  const observations:WorktreeObservation[]=considered.map(row=>({...row.observation,dirty:row.observation.missing?row.observation.dirty:evidence.get(row.path)?.dirty??null}));
  const hygiene=summarizeWorktreeHygiene({observations,defaultReliable:collected.defaultReliable,now:now()});
  const rows=considered.map((row,index)=>classifyWorktreeReviewRow({path:row.path,head:row.head,entry:hygiene.worktrees[index]!,
    evidence:evidence.get(row.path)??{dirty:null,ignored:null,inUse:[],useChecked:true,lease:false,projectFolder:ownFolder(row.path)}}));
  rows.sort((a,b)=>WORKTREE_REVIEW_GROUPS.indexOf(a.group)-WORKTREE_REVIEW_GROUPS.indexOf(b.group)||a.name.localeCompare(b.name));
  const base=collected.base;
  return {ok:true,review:{defaultBranch:base?base.replace(/^refs\/(?:remotes\/origin\/|heads\/)/,''):null,defaultReliable:collected.defaultReliable,
    summary:{linked:hygiene.linked,limits:hygiene.limits,state:hygiene.state,mayCreateNew:hygiene.mayCreateNew},
    rows,listTruncated:collected.rows.length>considered.length,useChecked:use.complete,checkedAt:new Date(now()).toISOString()}};
}

/** The budget line: 「연결 워크트리 7개 · 권장 5개 이하 · 상한 10개」. */
export function worktreeBudgetLine(summary:WorktreeReview['summary']):string{
  return `연결 워크트리 ${summary.linked}개 · 권장 ${summary.limits.recommendedMax}개 이하 · 상한 ${summary.limits.hardLimit}개`;
}
/** What the person should do with a row that is not offered. */
export function worktreeReviewAdvice(row:WorktreeReviewRow):string|null{
  if(row.group==='decide')return row.uniqueCommits!==null&&row.uniqueCommits>0
    ?`고유 커밋 ${row.uniqueCommits}개 — 머지하거나, 이유를 남기고 정리하세요`:'오래 조용합니다 — 머지하거나, 이유를 남기고 정리하세요';
  if(row.group==='review')return '3일 이상 조용합니다 — 아직 작업 중인지 확인하세요';
  if(row.protections.includes('registered-project'))return '등록된 프로젝트가 이 폴더를 씁니다 — 프로젝트 목록의 워크트리 「삭제」로 지우면 그 프로젝트 카드도 함께 정리됩니다';
  if(row.protections.includes('lease'))return '「도구 및 설정 → 작업공간 잠금 복구」에서 남은 잠금인지 확인할 수 있습니다';
  return null;
}

/**
 * The removal's own re-check, right before `git worktree remove` (after the route's primary, registration, lock and dirty checks).
 * Returns the refusal, or null when nothing found here stops it.
 */
export type WorktreeRemovalRefusal={code:'WORKTREE_MOVED'|'WORKTREE_REGISTERED_PROJECT'|'WORKTREE_IN_USE'|'WORKTREE_IN_USE_UNCHECKED'|'WORKTREE_HAS_IGNORED_FILES';error:string};
export function worktreeRemovalRefusal(input:{head:string|null;expectedHead?:string;inUse:readonly string[];useChecked:boolean;lease:boolean;ignored?:readonly string[]|null;
  /** Only the review asks (`protectRegistered`): the worktree panel's own 「삭제」 cleans the cards itself. */
  registered?:boolean}):WorktreeRemovalRefusal|null{
  if(input.expectedHead!==undefined&&input.head!==input.expectedHead)
    return {code:'WORKTREE_MOVED',error:'검토한 뒤 이 워크트리의 커밋이 바뀌었습니다. 다시 검토한 뒤 정리하세요.'};
  if(input.registered)
    return {code:'WORKTREE_REGISTERED_PROJECT',error:'등록된 프로젝트가 이 워크트리 폴더를 써서 지우지 않았습니다. 프로젝트 목록의 워크트리 「삭제」로 지우면 그 프로젝트 카드도 함께 정리됩니다.'};
  if(input.inUse.length)return {code:'WORKTREE_IN_USE',error:`이 워크트리에서 실행 중인 것이 있어 지우지 않았습니다(${input.inUse.join(', ')}). 끝낸 뒤 다시 시도하세요.`};
  if(input.lease)return {code:'WORKTREE_IN_USE',error:'다른 작업이 이 워크트리를 쓰는 중이라 지우지 않았습니다. 끝난 뒤 다시 시도하세요.'};
  if(!input.useChecked)return {code:'WORKTREE_IN_USE_UNCHECKED',error:'이 워크트리에서 실행 중인 것이 있는지 확인하지 못해 지우지 않았습니다. 잠시 뒤 다시 시도하세요.'};
  if(input.ignored===null)return {code:'WORKTREE_HAS_IGNORED_FILES',error:'무시된 파일(.env 등)이 있는지 확인하지 못해 지우지 않았습니다.'};
  if(input.ignored&&input.ignored.length)
    return {code:'WORKTREE_HAS_IGNORED_FILES',error:`무시된 파일이 있어 지우지 않았습니다(${input.ignored.slice(0,WORKTREE_IGNORED_SAMPLE).join(', ')}${input.ignored.length>WORKTREE_IGNORED_SAMPLE?' 외':''}). 필요한 파일을 옮긴 뒤 직접 정리하세요.`};
  return null;
}
/** A commit id as git reports it (SHA-1, or SHA-256 repositories). */
export const WORKTREE_HEAD_PATTERN=/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export const WORKTREE_LEASE_BUSY_MESSAGE='다른 작업이 이 프로젝트를 쓰는 중입니다 — 끝난 뒤 다시 시도하세요';
export const WORKTREE_LEASE_RECOVERY_MESSAGE='남은 작업공간 잠금이 있습니다 — 「도구 및 설정 → 작업공간 잠금 복구」에서 확인하세요';
export const WORKTREE_REMOVAL_UNKNOWN_MESSAGE='결과를 확인하지 못했습니다 — 다시 보내지 말고 목록을 다시 읽어 확인하세요';
/** Answers after which the worktree may or may not be gone: never retried, the list is read again instead. */
const UNKNOWN_REMOVAL_CODES=new Set(['GIT_WORKTREE_REMOVE_TIMEOUT','GIT_WORKTREE_REMOVE_INCOMPLETE','GIT_WORKTREE_VERIFY_FAILED',
  'GIT_WORKTREE_PRUNE_INCOMPLETE','ORCA_WORKTREE_REMOVE_INCOMPLETE']);
export type WorktreeRemovalOutcome=
  |{state:'removed';branchDeleted?:boolean;branchError?:string}
  |{state:'refused';code:string|null;message:string;lease:'busy'|'recovery'|null}
  |{state:'unknown';message:string};
/** One `/api/git-worktree-remove` answer → 「정리됨」, 「거절됨 — 사유」 or 「확인 못 함」. */
export function worktreeRemovalOutcome(status:number,data:unknown):WorktreeRemovalOutcome{
  const body=data&&typeof data==='object'?data as Record<string,unknown>:{};
  const code=typeof body.code==='string'?body.code:null;
  const message=typeof body.error==='string'&&body.error.trim()?body.error.trim():'';
  if(status>=200&&status<300&&body.success===true)return {state:'removed',
    ...(typeof body.branchDeleted==='boolean'?{branchDeleted:body.branchDeleted}:{}),...(typeof body.branchError==='string'?{branchError:body.branchError}:{})};
  if(code==='WORKSPACE_LEASE_BUSY')return {state:'refused',code,message:WORKTREE_LEASE_BUSY_MESSAGE,lease:'busy'};
  if(code==='WORKSPACE_LEASE_RECOVERY_REQUIRED')return {state:'refused',code,message:WORKTREE_LEASE_RECOVERY_MESSAGE,lease:'recovery'};
  // The lease is taken before the route runs: any other lease answer also means nothing was touched.
  if(code&&code.startsWith('WORKSPACE_LEASE_'))return {state:'refused',code,message:message||WORKTREE_LEASE_BUSY_MESSAGE,lease:'busy'};
  if(code&&UNKNOWN_REMOVAL_CODES.has(code))return {state:'unknown',message:WORKTREE_REMOVAL_UNKNOWN_MESSAGE};
  if(status>=400&&status<500)return {state:'refused',code,message:message||'이 워크트리는 지우지 않았습니다',lease:null};
  // A 5xx with a known pre-removal code (status, list, prune failure) is a refusal; anything else is not known.
  if(code&&/^(GIT_WORKTREE_(LIST|STATUS|PRUNE)_|GIT_PRIMARY_WORKTREE_NOT_FOUND)/.test(code))return {state:'refused',code,message:message||'이 워크트리는 지우지 않았습니다',lease:null};
  return {state:'unknown',message:WORKTREE_REMOVAL_UNKNOWN_MESSAGE};
}

const isString=(value:unknown):value is string=>typeof value==='string';
const nullableString=(value:unknown)=>isString(value)?value:null;
const nullableNumber=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)?value:null;
const PROTECTIONS=new Set(Object.keys(WORKTREE_PROTECTION_LABEL));
const RECOMMENDATIONS=new Set<WorktreeRecommendation>(['remove-merged','prune-missing','locked','decide-stale','review-idle','active','unknown']);
/** The screen's guard against an older or broken server answer: anything it cannot read is shown protected, never offered. */
export function normalizeWorktreeReview(data:unknown):WorktreeReview{
  const body=data&&typeof data==='object'?data as Record<string,any>:{};
  const summary=body.summary&&typeof body.summary==='object'?body.summary:{};
  const limits=summary.limits&&typeof summary.limits==='object'?summary.limits:{};
  const rows:WorktreeReviewRow[]=(Array.isArray(body.rows)?body.rows:[]).flatMap((raw:unknown)=>{
    if(!raw||typeof raw!=='object')return [];
    const row=raw as Record<string,unknown>;
    if(!isString(row.path)||!row.path||!isString(row.name))return [];
    const protections=(Array.isArray(row.protections)?row.protections:[]).filter((p:unknown):p is WorktreeProtection=>isString(p)&&PROTECTIONS.has(p));
    const recommendation=RECOMMENDATIONS.has(row.recommendation as WorktreeRecommendation)?row.recommendation as WorktreeRecommendation:'unknown';
    const group=WORKTREE_REVIEW_GROUPS.includes(row.group as WorktreeReviewGroup)?row.group as WorktreeReviewGroup:'protected';
    const missing=row.missing===true;
    const removable=row.removable===true&&!protections.length&&(group==='removable'||group==='prune');
    const shownGroup:WorktreeReviewGroup=removable||group!=='removable'&&group!=='prune'?group:'protected';
    if(!protections.length&&shownGroup==='protected')protections.push('unknown');
    return [{path:row.path,name:row.name,branch:nullableString(row.branch),head:isString(row.head)&&WORKTREE_HEAD_PATTERN.test(row.head)?row.head:null,
      detached:row.detached===true,recommendation,idleDays:nullableNumber(row.idleDays),uniqueCommits:nullableNumber(row.uniqueCommits),
      lastActivityAt:nullableString(row.lastActivityAt),dirty:typeof row.dirty==='boolean'?row.dirty:null,locked:row.locked===true,missing,
      protections,inUse:(Array.isArray(row.inUse)?row.inUse:[]).filter(isString),ignoredSample:(Array.isArray(row.ignoredSample)?row.ignoredSample:[]).filter(isString),
      ignoredCount:nullableNumber(row.ignoredCount)??0,group:shownGroup,removable}];
  });
  const state:WorktreeBudgetState=summary.state==='over-recommended'||summary.state==='at-limit'?summary.state:'ok';
  return {defaultBranch:nullableString(body.defaultBranch),defaultReliable:body.defaultReliable===true,
    summary:{linked:nullableNumber(summary.linked)??rows.filter(row=>!row.missing).length,
      limits:{recommendedMax:nullableNumber(limits.recommendedMax)??5,hardLimit:nullableNumber(limits.hardLimit)??10,
        reviewDays:nullableNumber(limits.reviewDays)??3,decideDays:nullableNumber(limits.decideDays)??7},state,mayCreateNew:summary.mayCreateNew!==false},
    rows,listTruncated:body.listTruncated===true,useChecked:body.useChecked===true,checkedAt:nullableString(body.checkedAt)??''};
}
