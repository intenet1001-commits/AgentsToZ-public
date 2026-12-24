import {spawn} from 'node:child_process';
import {existsSync,readFileSync,statSync} from 'node:fs';
import {basename,isAbsolute,resolve as resolvePath} from 'node:path';
import {summarizeWorktreeHygiene,type WorktreeObservation} from './worktreeHygiene';
import {macStubIsSafeToRunSync} from './macDeveloperToolsGuard';

/**
 * Read-only local git facts for one registered project, so an OPS answering a question from another device can cite
 * what this Mac's history says without a shell command (which would stop at an approval prompt).
 *
 * The boundary, all enforced here:
 * - Fixed argv per view; inputs are validated values, never argv fragments. Literal pathspecs, `--end-of-options`.
 * - Nothing is fetched (`protocol.allow=never`, no lazy fetch), nothing is written (`--no-optional-locks`), no hook,
 *   fsmonitor, external diff, textconv, signature check or system/global config runs.
 * - Working-tree status is skipped when the repository configures a content filter, because status may run it.
 * - No diff bodies, no absolute paths, no remote names or URLs, no author identities. Commit text is redacted and bounded;
 *   it is data from the repository, not an instruction.
 */
export type ProjectGitView='summary'|'log'|'show'|'worktrees';
export interface ProjectGitReadInput {view?:unknown;limit?:unknown;query?:unknown;path?:unknown;since?:unknown;ref?:unknown;rev?:unknown}
export interface ProjectGitReadOptions {view:ProjectGitView;limit:number;query?:string;path?:string;since?:string;ref?:string;rev?:string}
export class ProjectGitReadError extends Error {constructor(readonly code:string,message:string){super(message);this.name='ProjectGitReadError';}}
function fail(code:string,message:string):never{throw new ProjectGitReadError(code,message);}

export const PROJECT_GIT_LOG_MAX=50;
const SUMMARY_COMMITS=10,STATUS_PATHS=20,SHOW_FILES=100,SUBJECT_BYTES=200,BODY_BYTES=2000,COMMAND_MS=5000,TOTAL_MS=12_000,OUTPUT_BYTES=512*1024;

const controlCharacters=/[\u0000-\u001f\u007f]/;
/** Normalize and validate tool input. Every value that reaches argv is checked against a narrow shape. */
export function projectGitReadOptions(input:ProjectGitReadInput):ProjectGitReadOptions{
  const view=input.view===undefined?'summary':input.view;
  if(view!=='summary'&&view!=='log'&&view!=='show'&&view!=='worktrees')fail('PROJECT_GIT_INPUT_INVALID','view는 summary, log, show, worktrees 중 하나여야 합니다.');
  const limit=input.limit===undefined?20:input.limit;
  if(!Number.isInteger(limit)||Number(limit)<1||Number(limit)>PROJECT_GIT_LOG_MAX)fail('PROJECT_GIT_INPUT_INVALID',`limit은 1-${PROJECT_GIT_LOG_MAX} 사이 정수여야 합니다.`);
  const out:ProjectGitReadOptions={view:view as ProjectGitView,limit:Number(limit)};
  if(input.query!==undefined){
    if(typeof input.query!=='string'||!input.query.trim()||input.query.length>200||controlCharacters.test(input.query))fail('PROJECT_GIT_INPUT_INVALID','query는 200자 이하 한 줄 글이어야 합니다.');
    out.query=input.query.trim();
  }
  if(input.path!==undefined){
    const path=input.path;
    if(typeof path!=='string'||!path||path.length>300||controlCharacters.test(path)||path.startsWith('/')||path.startsWith('-')||/^[A-Za-z]:/.test(path)
      ||path.includes('\\')||path.split('/').some(part=>part==='..'))fail('PROJECT_GIT_INPUT_INVALID','path는 프로젝트 안의 상대 경로여야 합니다.');
    out.path=path;
  }
  if(input.since!==undefined){
    if(typeof input.since!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(input.since)||Number.isNaN(Date.parse(input.since+'T00:00:00Z')))fail('PROJECT_GIT_INPUT_INVALID','since는 YYYY-MM-DD 날짜여야 합니다.');
    out.since=input.since;
  }
  if(input.ref!==undefined){
    const ref=input.ref;
    // A branch or tag name. No revision syntax (^, ~, :, @{), no ranges, nothing that reads as an option.
    if(typeof ref!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._\/-]{0,99}$/.test(ref)||ref.includes('..')||ref.endsWith('.lock')||ref.endsWith('/'))
      fail('PROJECT_GIT_INPUT_INVALID','ref는 브랜치나 태그 이름이어야 합니다.');
    out.ref=ref;
  }
  if(input.rev!==undefined){
    if(typeof input.rev!=='string'||!/^[0-9a-f]{7,40}$/i.test(input.rev))fail('PROJECT_GIT_INPUT_INVALID','rev는 7-40자리 커밋 해시여야 합니다.');
    out.rev=input.rev.toLowerCase();
  }
  if(out.view==='show'&&!out.rev)fail('PROJECT_GIT_INPUT_INVALID','show에는 rev(커밋 해시)가 필요합니다.');
  if(out.view!=='show'&&out.rev)fail('PROJECT_GIT_INPUT_INVALID','rev는 show에서만 씁니다.');
  if(out.view!=='log'&&(out.query||out.path||out.since||out.ref))fail('PROJECT_GIT_INPUT_INVALID','query, path, since, ref는 log에서만 씁니다.');
  if(out.view==='worktrees'&&input.limit!==undefined)fail('PROJECT_GIT_INPUT_INVALID','worktrees에는 다른 조건을 쓰지 않습니다.');
  return out;
}

const utf8=new TextEncoder();
function clip(value:string,max:number):{text:string;truncated:boolean}{
  if(utf8.encode(value).length<=max)return {text:value,truncated:false};
  let text=value;while(utf8.encode(text).length>max-1)text=text.slice(0,Math.max(0,Math.floor(text.length*0.9)));
  return {text:text.replace(/[\ud800-\udbff]$/,'')+'…',truncated:true};
}
/** Repository text is data. Secrets, local paths, remote locations and e-mail addresses never leave this Mac. */
export function projectGitText(value:string,max:number):string{
  const text=value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,'[redacted key]')
    .replace(/(?:sk-(?:ant-)?|gh[pousr]_)[\w-]{12,}/g,'[redacted]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}/gi,'[redacted]')
    .replace(/\b(?:xoxe\.)?xox[baprs]-[A-Za-z0-9-]{10,}/gi,'[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/g,'[redacted]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g,'[redacted]')
    .replace(/((?:password|passwd|secret|access_token|refresh_token|service_role|api[_-]?key|authorization|token)\s*["']?\s*[:=]\s*)[^\s,;}]+/gi,'$1[redacted]')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]+:[^\s/@]+@[^\s]+/gi,'[redacted URL]')
    .replace(/\b(?:ssh:\/\/|git@)[^\s<>"'`]+/gi,'[withheld remote]')
    .replace(/(?:\/Users|\/home|\/private|\/var\/folders|\/Volumes|\/tmp)\/[^\s"'<>`)\]}]*/g,'[path withheld]')
    .replace(/(^|[\s("'`])~\/[^\s"'<>`)\]}]*/g,'$1[path withheld]')
    .replace(/\b[A-Za-z]:\\[^\s"'<>]*/g,'[path withheld]')
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g,'[email withheld]');
  return clip(text,max).text;
}

/** Only a repository-relative path: anything absolute or escaping is withheld instead of shown. */
function relativeGitPath(value:string):string|null{
  if(!value||value.includes('\ufffd')||value.startsWith('/')||/^[A-Za-z]:/.test(value)||value.includes('\\')||value.split('/').some(p=>!p||p==='.'||p==='..'))return null;
  return projectGitText(value,240);
}

const GIT_CANDIDATES=['/usr/bin/git','/opt/homebrew/bin/git','/usr/local/bin/git'];
function gitExecutable():string{
  // /usr/bin/git is the macOS installer-window stub until Apple developer tools exist (src/macDeveloperToolsGuard.ts).
  const found=GIT_CANDIDATES.find(path=>existsSync(path)&&macStubIsSafeToRunSync(process.platform,path));
  return found??fail('PROJECT_GIT_UNAVAILABLE','이 기기에서 git을 찾지 못했습니다.');
}
/** Global options on every call. Repository-local config still applies; these keys override it. */
const GIT_GLOBAL=['--no-optional-locks','--literal-pathspecs','--no-pager',
  '-c','core.fsmonitor=false','-c','core.untrackedCache=false','-c','core.hooksPath=/dev/null','-c','protocol.allow=never',
  '-c','log.showSignature=false','-c','color.ui=never','-c','core.quotePath=false','-c','log.decorate=false','-c','diff.external='];
interface GitRun {code:number|null;stdout:string}
type Runner=(cwd:string,args:string[],deadline:number)=>Promise<GitRun>;
/** Environment and Git controls for a fixed, local-only repository read. */
export function projectGitReadInvocation(args:string[]){
  const env:Record<string,string>={PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LC_ALL:'C',HOME:'/nonexistent',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',
    GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ATTR_NOSYSTEM:'1',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_PAGER:'cat',PAGER:'cat',GIT_LITERAL_PATHSPECS:'1'};
  return {argv:[...GIT_GLOBAL,...args],env};
}
/** Killed at its own or the read's deadline, or when its output exceeds the bound. */
const runGit:Runner=(cwd,args,deadline)=>new Promise((resolve,reject)=>{
  const {argv,env}=projectGitReadInvocation(args);
  let child:ReturnType<typeof spawn>;
  try{child=spawn(gitExecutable(),argv,{cwd,env,stdio:['ignore','pipe','ignore']});}
  catch(error){reject(error instanceof ProjectGitReadError?error:new ProjectGitReadError('PROJECT_GIT_UNAVAILABLE','git을 실행하지 못했습니다.'));return;}
  const chunks:Buffer[]=[];let total=0,overflow=false,timedOut=false,failed=false;
  const stop=()=>{try{child.kill('SIGKILL');}catch{}};
  const timer=setTimeout(()=>{timedOut=true;stop();},Math.max(1,Math.min(COMMAND_MS,deadline-Date.now())));
  child.stdout?.on('data',(bytes:Buffer)=>{total+=bytes.length;if(total>OUTPUT_BYTES){overflow=true;stop();return;}chunks.push(bytes);});
  child.once('error',()=>{failed=true;});
  child.once('close',code=>{
    clearTimeout(timer);
    if(timedOut)return reject(new ProjectGitReadError('PROJECT_GIT_TIMEOUT','git 읽기가 제한 시간 안에 끝나지 않았습니다.'));
    if(failed)return reject(new ProjectGitReadError('PROJECT_GIT_UNAVAILABLE','git을 실행하지 못했습니다.'));
    if(overflow)return reject(new ProjectGitReadError('PROJECT_GIT_OUTPUT_TOO_LARGE','git 출력이 너무 커서 읽지 않았습니다. 범위를 좁혀 다시 물어보세요.'));
    resolve({code,stdout:Buffer.concat(chunks).toString('utf8')});
  });
});

const COMMIT_FORMAT='--format=%H%x1f%cI%x1f%s%x1e';
interface Commit {sha:string;committedAt:string;subject:string}
function commits(stdout:string):Commit[]{
  return stdout.split('\x1e').map(row=>row.replace(/^\n/,'')).filter(Boolean).flatMap(row=>{
    const [sha,committedAt,subject]=row.split('\x1f');
    return sha&&/^[0-9a-f]{40}$/.test(sha)?[{sha:sha.slice(0,12),committedAt:committedAt??'',subject:projectGitText(subject??'',SUBJECT_BYTES)}]:[];
  });
}

/** `git worktree list --porcelain` → the worktree folders, the main one first. */
export function parseWorktreeListPorcelain(stdout:string):string[]{
  return stdout.split('\n').filter(line=>line.startsWith('worktree ')).map(line=>line.slice('worktree '.length)).filter(Boolean);
}
/** Every worktree of the repository holding a registered folder (main first), with the same locked-down git as the reads
 *  below; [] outside a repository. Used to tell which open AI sessions run in this project's linked worktrees. */
export async function readProjectWorktrees(root:string):Promise<string[]>{
  const result=await runGit(root,['worktree','list','--porcelain'],Date.now()+COMMAND_MS);
  return result.code===0?parseWorktreeListPorcelain(result.stdout):[];
}

export interface ProjectGitReadResult {repository:boolean;view:ProjectGitView;[key:string]:unknown}

/**
 * `root` is the registered project's canonical folder (resolved by the caller from a registered project ID). It may be a
 * subfolder of a larger repository; then history and status are scoped to that folder.
 */
export async function readProjectGit(root:string,options:ProjectGitReadOptions,runner:Runner=runGit,now=Date.now):Promise<ProjectGitReadResult>{
  const deadline=now()+TOTAL_MS,git=(args:string[])=>runner(root,args,deadline);
  const inside=await git(['rev-parse','--is-inside-work-tree']);
  if(inside.code!==0||inside.stdout.trim()!=='true')return {repository:false,view:options.view,message:'이 프로젝트 폴더는 git 저장소가 아닙니다.'};
  const prefix=(await git(['rev-parse','--show-prefix'])).stdout.trim();
  // A project that is a subfolder of a repository reads only its own folder. '.' is relative to the project folder.
  const scope=prefix?['--','.']:[];
  const head=await git(['rev-parse','--verify','--quiet','HEAD']);
  const hasHead=head.code===0&&/^[0-9a-f]{40}\s*$/.test(head.stdout);
  if(options.view==='worktrees')return worktrees(root,runner,now);
  if(options.view==='summary')return summary(git,scope,hasHead,head.stdout.trim());
  if(options.view==='log')return log(git,options,scope,hasHead);
  return show(git,options.rev!,hasHead);
}

async function summary(git:(args:string[])=>Promise<GitRun>,scope:string[],hasHead:boolean,headSha:string):Promise<ProjectGitReadResult>{
  const branchRun=await git(['symbolic-ref','--quiet','--short','HEAD']);
  const branch=branchRun.code===0?projectGitText(branchRun.stdout.trim(),120):null;
  let upstream:{tracking:boolean;ahead:number|null;behind:number|null;gone:boolean}|null=null;
  if(branch&&branchRun.code===0){
    const track=await git(['for-each-ref','--format=%(upstream)%1f%(upstream:track,nobracket)','--end-of-options','refs/heads/'+branchRun.stdout.trim()]);
    const [ref,state]=track.stdout.trim().split('\x1f');
    // The remote's name and URL stay local; whether a tracked upstream exists and how far apart, as of the last fetch.
    if(track.code===0&&ref)upstream={tracking:true,gone:/gone/.test(state??''),ahead:Number(/ahead (\d+)/.exec(state??'')?.[1]??0),behind:Number(/behind (\d+)/.exec(state??'')?.[1]??0)};
    else upstream={tracking:false,ahead:null,behind:null,gone:false};
  }
  const recent=hasHead?commits((await git(['log','-n',String(SUMMARY_COMMITS),'--no-ext-diff','--no-textconv',COMMIT_FORMAT,...scope])).stdout):[];
  const tag=hasHead?await git(['describe','--tags','--abbrev=0','HEAD']):null;
  return {repository:true,view:'summary',branch,detached:branchRun.code!==0&&hasHead,head:hasHead?headSha.slice(0,12):null,
    upstream,upstreamAsOf:'마지막 fetch 기준(이 읽기는 원격에 접속하지 않습니다)',
    latestTag:tag&&tag.code===0?projectGitText(tag.stdout.trim(),120):null,
    workingTree:await workingTree(git,scope),recentCommits:recent};
}

async function workingTree(git:(args:string[])=>Promise<GitRun>,scope:string[]){
  // Status may run a configured content filter (clean/process). With system and global config off, only this
  // repository's own config can define one; skip status rather than run it.
  const filters=await git(['config','--name-only','--get-regexp','^filter\\.']);
  if(filters.code===0&&filters.stdout.trim())return {checked:false,reason:'이 저장소는 내용 필터를 설정해 작업 트리 상태를 읽지 않았습니다.'};
  const status=await git(['status','--porcelain=v2','-z','--untracked-files=normal','--ignore-submodules=all',...scope]);
  if(status.code!==0)return {checked:false,reason:'작업 트리 상태를 읽지 못했습니다.'};
  let staged=0,unstaged=0,untracked=0,conflicted=0;const paths:{state:string;path:string}[]=[];
  const records=status.stdout.split('\0');
  for(let i=0;i<records.length;i++){
    const record=records[i]!;if(!record)continue;
    const kind=record[0];let path:string|undefined,state='';
    if(kind==='1'){const f=record.split(' ');const xy=f[1]??'..';path=f.slice(8).join(' ');state=xy;if(xy[0]!=='.')staged++;if(xy[1]!=='.')unstaged++;}
    else if(kind==='2'){const f=record.split(' ');const xy=f[1]??'..';path=f.slice(9).join(' ');state=xy;if(xy[0]!=='.')staged++;if(xy[1]!=='.')unstaged++;i++;}
    else if(kind==='u'){const f=record.split(' ');path=f.slice(10).join(' ');state='conflict';conflicted++;}
    else if(kind==='?'){path=record.slice(2);state='untracked';untracked++;}
    else continue;
    const safe=path?relativeGitPath(path):null;if(safe&&paths.length<STATUS_PATHS)paths.push({state,path:safe});
  }
  const total=staged+unstaged+untracked+conflicted;
  return {checked:true,clean:total===0,staged,unstaged,untracked,conflicted,paths,pathsTruncated:paths.length<total};
}

async function log(git:(args:string[])=>Promise<GitRun>,options:ProjectGitReadOptions,scope:string[],hasHead:boolean):Promise<ProjectGitReadResult>{
  let start='HEAD';
  if(options.ref){
    const verified=await git(['rev-parse','--verify','--quiet','--end-of-options',options.ref+'^{commit}']);
    if(verified.code!==0||!/^[0-9a-f]{40}\s*$/.test(verified.stdout))return {repository:true,view:'log',ref:options.ref,found:false,commits:[],message:'그 이름의 브랜치나 태그가 이 기기 저장소에 없습니다.'};
    start=verified.stdout.trim();
  }else if(!hasHead)return {repository:true,view:'log',commits:[],message:'아직 커밋이 없습니다.'};
  const args=['log','-n',String(options.limit),'--no-ext-diff','--no-textconv',COMMIT_FORMAT];
  if(options.since)args.push('--since='+options.since);
  if(options.query)args.push('--fixed-strings','--regexp-ignore-case','--grep='+options.query);
  args.push('--end-of-options',start);
  // A path is literal (GIT_LITERAL_PATHSPECS) and relative to the project folder.
  if(options.path)args.push('--',options.path);else args.push(...scope);
  const run=await git(args);
  if(run.code!==0)return {repository:true,view:'log',commits:[],message:'커밋 기록을 읽지 못했습니다.'};
  const list=commits(run.stdout);
  return {repository:true,view:'log',...(options.ref?{ref:options.ref,found:true}:{}),query:options.query??null,path:options.path?relativeGitPath(options.path):null,
    since:options.since??null,commits:list,limitReached:list.length>=options.limit};
}

async function show(git:(args:string[])=>Promise<GitRun>,rev:string,hasHead:boolean):Promise<ProjectGitReadResult>{
  const verified=await git(['rev-parse','--verify','--quiet','--end-of-options',rev+'^{commit}']);
  if(verified.code!==0||!/^[0-9a-f]{40}\s*$/.test(verified.stdout))return {repository:true,view:'show',found:false,message:'그 커밋이 이 기기 저장소에 없습니다.'};
  const sha=verified.stdout.trim();
  const meta=await git(['show','--no-patch','--no-ext-diff','--no-textconv','--format=%H%x1f%cI%x1f%P%x1f%s%x1f%b','--end-of-options',sha]);
  const [,committedAt,parents,subject,body]=meta.stdout.split('\x1f');
  const files=await git(['show','--name-status','-z','--format=','--no-ext-diff','--no-textconv','--no-renames','--end-of-options',sha]);
  const changed:{status:string;path:string}[]=[];let withheld=0,more=false;
  const parts=files.stdout.split('\0').filter(part=>part!=='');
  for(let i=0;i+1<parts.length;i+=2){
    const status=parts[i]!.trim().slice(0,1),path=relativeGitPath(parts[i+1]!);
    if(!path){withheld++;continue;}
    if(changed.length>=SHOW_FILES){more=true;continue;}
    changed.push({status,path});
  }
  const inHead=hasHead?(await git(['merge-base','--is-ancestor','--end-of-options',sha,'HEAD'])).code===0:false;
  const upstream=await git(['rev-parse','--verify','--quiet','@{upstream}']);
  const inUpstream=upstream.code===0?(await git(['merge-base','--is-ancestor','--end-of-options',sha,upstream.stdout.trim()])).code===0:null;
  return {repository:true,view:'show',found:true,sha:sha.slice(0,12),committedAt:committedAt??'',parents:(parents??'').trim().split(/\s+/).filter(Boolean).length,
    subject:projectGitText(subject??'',SUBJECT_BYTES),body:projectGitText((body??'').trim(),BODY_BYTES),
    files:changed,filesTruncated:more,pathsWithheld:withheld,inHead,inUpstream,upstreamAsOf:'마지막 fetch 기준'};
}

export interface WorktreeListEntry {path:string;head:string|null;branch:string|null;detached:boolean;locked:boolean;prunable:boolean;bare:boolean}
/** Every record of `git worktree list --porcelain`, the main worktree first. */
export function parseWorktreeListRecords(stdout:string):WorktreeListEntry[]{
  const out:WorktreeListEntry[]=[];let current:WorktreeListEntry|null=null;
  for(const line of stdout.split('\n')){
    if(line.startsWith('worktree ')){current={path:line.slice(9),head:null,branch:null,detached:false,locked:false,prunable:false,bare:false};out.push(current);continue;}
    if(!current)continue;
    if(line.startsWith('HEAD '))current.head=/^[0-9a-f]{40}$/.test(line.slice(5))?line.slice(5):null;
    else if(line.startsWith('branch '))current.branch=line.slice(7).replace(/^refs\/heads\//,'');
    else if(line==='detached')current.detached=true;
    else if(line==='bare')current.bare=true;
    else if(line==='locked'||line.startsWith('locked '))current.locked=true;
    else if(line==='prunable'||line.startsWith('prunable '))current.prunable=true;
  }
  return out.filter(entry=>entry.path);
}

const WORKTREE_INSPECT_MAX=120,WORKTREE_TOTAL_MS=30_000,WORKTREE_NAME_BYTES=120,WORKTREE_CHANGED_FILES=50;
/** Repository-relative paths in `status --porcelain=v2 -z` output (renames: the new path). Never leaves this Mac. */
export function worktreeStatusPaths(stdout:string):string[]{
  const records=stdout.split('\0'),paths:string[]=[];
  for(let i=0;i<records.length;i++){
    const record=records[i]!;if(!record)continue;
    if(record[0]==='1')paths.push(record.split(' ').slice(8).join(' '));
    else if(record[0]==='2'){paths.push(record.split(' ').slice(9).join(' '));i++;}
    else if(record[0]==='u')paths.push(record.split(' ').slice(10).join(' '));
    else if(record[0]==='?')paths.push(record.slice(2));
  }
  return paths.filter(path=>relativeGitPath(path)!==null);
}
/** When this worktree last changed: its index (staging, checkout, merge) as recorded by git, or null. */
function worktreeIndexTime(path:string):number|null{
  try{
    const pointer=readFileSync(path+'/.git','utf8').trim();
    const gitdir=/^gitdir: (.+)$/.exec(pointer)?.[1];
    if(!gitdir)return null;
    return statSync(resolvePath(isAbsolute(gitdir)?gitdir:path+'/'+gitdir,'index')).mtimeMs;
  }catch{return null;}
}

export type ProjectGitRunner=Runner;
/** One linked worktree as git reports it, with its lifecycle observation. The absolute path stays on this Mac. */
export interface WorktreeCollectionRow {path:string;head:string|null;branch:string|null;observation:WorktreeObservation}
export type WorktreeCollection={ok:false}|{ok:true;primary:WorktreeListEntry|null;rows:WorktreeCollectionRow[];base:string|null;
  defaultReliable:boolean;statusAllowed:boolean;inspected:number};
/**
 * The observations behind the read-only worktrees view, also read by the desktop cleanup review (src/worktreeCleanupRules.ts),
 * which needs the paths and HEADs this view never sends. Same locked-down git, same 120-worktree and 30-second bounds.
 */
export async function collectWorktreeObservations(root:string,runner:Runner=runGit,now:()=>number=Date.now):Promise<WorktreeCollection>{
  const deadline=now()+WORKTREE_TOTAL_MS,at=(cwd:string,args:string[])=>runner(cwd,args,deadline);
  const list=await at(root,['worktree','list','--porcelain']);
  if(list.code!==0)return {ok:false};
  const [main,...linkedRecords]=parseWorktreeListRecords(list.stdout);
  const originHead=await at(root,['symbolic-ref','--quiet','refs/remotes/origin/HEAD']);
  const base=originHead.code===0&&/^refs\/remotes\/origin\/[^\s]+$/.test(originHead.stdout.trim())?originHead.stdout.trim()
    :main?.branch?'refs/heads/'+main.branch:null;
  const defaultReliable=originHead.code===0&&!!base;
  const filters=await at(root,['config','--name-only','--get-regexp','^filter\\.']);
  const statusAllowed=!(filters.code===0&&filters.stdout.trim());
  const rows:WorktreeCollectionRow[]=[];let inspected=0;
  for(const record of linkedRecords){
    const missing=record.prunable||!existsSync(record.path);
    const observation:WorktreeObservation={name:projectGitText(basename(record.path),WORKTREE_NAME_BYTES),branch:record.branch?projectGitText(record.branch,WORKTREE_NAME_BYTES):null,
      detached:record.detached,locked:record.locked,missing,uniqueCommits:null,lastActivityAt:null,dirty:null};
    if(!missing&&inspected<WORKTREE_INSPECT_MAX&&now()<deadline-2_000){
      inspected++;
      const times:number[]=[];
      if(record.head){
        if(base){
          const unique=await at(root,['rev-list','--count','--end-of-options',base+'..'+record.head]);
          const count=Number.parseInt(unique.stdout.trim(),10);
          if(unique.code===0&&Number.isInteger(count)&&count>=0)observation.uniqueCommits=count;
        }
        const committed=await at(root,['log','-1','--format=%cI','--end-of-options',record.head]);
        const time=Date.parse(committed.stdout.trim());if(committed.code===0&&Number.isFinite(time))times.push(time);
      }
      const index=worktreeIndexTime(record.path);if(index!==null)times.push(index);
      if(times.length)observation.lastActivityAt=new Date(Math.max(...times)).toISOString();
      if(statusAllowed){
        const status=await at(record.path,['status','--porcelain=v2','-z','--untracked-files=normal','--ignore-submodules=all']);
        if(status.code===0){
          observation.dirty=status.stdout.length>0;
          // Edits that were never staged leave the index untouched; their files' own times show the work is current.
          const changed=worktreeStatusPaths(status.stdout).slice(0,WORKTREE_CHANGED_FILES);
          for(const path of changed){try{times.push(statSync(record.path+'/'+path).mtimeMs);}catch{}}
          if(times.length)observation.lastActivityAt=new Date(Math.max(...times)).toISOString();
        }
      }
    }
    rows.push({path:record.path,head:record.head,branch:record.branch,observation});
  }
  return {ok:true,primary:main??null,rows,base,defaultReliable,statusAllowed,inspected};
}

/**
 * Linked worktrees of the repository holding the project, checked against the lifecycle limits in
 * src/worktreeHygiene.ts. Folder names only; their absolute paths stay on this Mac. Nothing is removed or pruned.
 */
async function worktrees(root:string,runner:Runner,now:()=>number):Promise<ProjectGitReadResult>{
  const collected=await collectWorktreeObservations(root,runner,now);
  if(!collected.ok)return {repository:true,view:'worktrees',message:'워크트리 목록을 읽지 못했습니다.'};
  const {base,defaultReliable,statusAllowed,inspected}=collected,observations=collected.rows.map(row=>row.observation);
  const hygiene=summarizeWorktreeHygiene({observations,defaultReliable,now:now()});
  const shown=hygiene.worktrees.slice(0,WORKTREE_INSPECT_MAX);
  return {repository:true,view:'worktrees',defaultBranch:base?projectGitText(base.replace(/^refs\/(?:remotes\/|heads\/)/,''),WORKTREE_NAME_BYTES):null,defaultReliable,
    ...hygiene,worktrees:shown,listTruncated:shown.length<hygiene.worktrees.length,inspectedAll:inspected===observations.filter(entry=>!entry.missing).length,
    statusChecked:statusAllowed,asOf:'이 기기의 로컬 상태 기준(원격에 접속하지 않으며 아무것도 지우지 않습니다)'};
}
