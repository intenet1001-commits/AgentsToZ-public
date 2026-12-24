import {existsSync,lstatSync,readFileSync,rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {MACOS_INSTALL_HELPER_PATH,macosAppInstallHelperEnv} from './macosAppInstallEnv';
import {TESTER_SHARD_TAIL_CHARS,type TesterCheckState,type TesterShardCheckResult} from './testerShardProtocol';
import type {TesterGitResult} from './testerShardHost';
import {macSafeGitCommand,macSafePythonCommand,MAC_DEVELOPER_TOOLS_MISSING_MESSAGE} from './macDeveloperToolsGuard';

/**
 * The real effects of a tester shard on the receiving Mac. Every process gets a clean environment: this sidecar's
 * `PORTMGR_*` capability tokens and an agent's `CLAUDE*`/`CODEX_HOME` never reach a project's tests (the same rule as
 * the app relaunch helper, c55693c0). Git never prompts (`GIT_TERMINAL_PROMPT=0`) and never runs local hooks for the
 * disposable worktree.
 */
const TOOL_DIRS=(home:string)=>[join(home,'.bun/bin'),'/opt/homebrew/bin','/usr/local/bin',join(home,'.cargo/bin'),join(home,'.local/bin'),join(home,'.local/share/mise/shims')];
export function testerShardEnv(source:Readonly<Record<string,string|undefined>>=process.env,home=homedir()):Record<string,string>{
  const env=macosAppInstallHelperEnv(source);
  // /usr/bin first: the system python3 is what the runner is written for (a pyenv shim there made checks time out).
  env.PATH=[MACOS_INSTALL_HELPER_PATH,...TOOL_DIRS(home).filter(dir=>existsSync(dir))].join(':');
  env.GIT_TERMINAL_PROMPT='0';
  // An ssh `origin` fetches through the person's agent; nothing else of the sidecar's environment is kept.
  if(source.SSH_AUTH_SOCK)env.SSH_AUTH_SOCK=source.SSH_AUTH_SOCK;
  if(!env.LANG)env.LANG='en_US.UTF-8';
  return env;
}
export function testerBunPath(home=homedir()):string|null{
  for(const dir of TOOL_DIRS(home)){const path=join(dir,'bun');if(existsSync(path))return path;}
  return null;
}
async function spawnBounded(argv:string[],cwd:string,env:Record<string,string>,timeoutMs:number):Promise<TesterGitResult>{
  const child=Bun.spawn(argv,{cwd,env,stdin:'ignore',stdout:'pipe',stderr:'pipe'});
  let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;try{child.kill('SIGKILL');}catch{}},timeoutMs);
  try{
    const [stdout,stderr]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text()]);
    await child.exited;
    return {code:timedOut?null:child.exitCode,stdout,stderr};
  }finally{clearTimeout(timer);}
}
export function createTesterGit(env:Record<string,string>=testerShardEnv()){
  // A community Mac without developer tools must not show an installer window for another device's request.
  return async (args:string[],cwd:string,timeoutMs:number):Promise<TesterGitResult>=>{const git=macSafeGitCommand();
    return git?spawnBounded([git,'-c','core.hooksPath=/dev/null',...args],cwd,env,timeoutMs):{code:127,stdout:'',stderr:MAC_DEVELOPER_TOOLS_MISSING_MESSAGE};};
}
const sameFile=(a:string,b:string)=>{try{return readFileSync(a).equals(readFileSync(b));}catch{return false;}};
/**
 * A fresh worktree has no dependencies. Each tracked package folder (up to three levels) gets an APFS clone of the
 * primary checkout's `node_modules` — instant, and the primary is never written through it (a symlink let tests write
 * into it, and made some checks fail falsely). When the worktree's lockfile differs from the primary's, or there was
 * nothing to clone, the project's own `bun install --frozen-lockfile` reconciles it.
 */
export async function prepareTesterWorktree(input:{primary:string;worktree:string},env:Record<string,string>=testerShardEnv()):Promise<void>{
  const git=createTesterGit(env);
  const listed=await git(['ls-files','-z','--','package.json','*/package.json','*/*/package.json','*/*/*/package.json'],input.worktree,30_000);
  if(listed.code!==0)throw new Error('패키지 목록을 읽지 못했습니다.');
  const dirs=[...new Set(listed.stdout.split('\0').filter(Boolean).map(file=>file.split('/').slice(0,-1).join('/')))]
    .filter(dir=>!dir.split('/').includes('node_modules'));
  const bun=testerBunPath();
  for(const dir of dirs){
    const source=join(input.primary,dir,'node_modules'),target=join(input.worktree,dir,'node_modules');
    if(existsSync(target))continue;
    let cloned=false;
    try{
      if(lstatSync(source).isDirectory()){
        const copy=await spawnBounded(['/bin/cp','-c','-R',source,target],input.worktree,env,300_000);
        cloned=copy.code===0;
        if(!cloned)rmSync(target,{recursive:true,force:true});
      }
    }catch{}
    const lock=['bun.lock','bun.lockb'].find(name=>existsSync(join(input.worktree,dir,name)));
    if(!lock||cloned&&sameFile(join(input.primary,dir,lock),join(input.worktree,dir,lock)))continue;
    if(!bun)throw new Error('bun을 찾지 못해 의존성을 설치하지 못했습니다.');
    const install=await spawnBounded([bun,'install','--frozen-lockfile'],join(input.worktree,dir),env,600_000);
    if(install.code!==0)throw new Error(`${dir||'.'}에서 bun install이 실패했습니다: ${(install.stderr||install.stdout).trim().slice(-200)}`);
  }
}
const CHECK_STATES=new Set<TesterCheckState>(['passed','failed','skipped','missingTool','blocked','interrupted']);
/** One check through the project's own runner, then exactly the report of the run name it was given. */
export async function runTesterCheck(input:{worktree:string;profile:string;check:string;runId:string},env:Record<string,string>=testerShardEnv()):Promise<TesterShardCheckResult>{
  // Without Apple developer tools /usr/bin/python3 is the installer-window stub: report a missing tool, run nothing.
  const python=macSafePythonCommand('/usr/bin/python3');
  if(!python)return {id:input.check,state:'missingTool',reason:'developer-tools-missing',exitCode:null,tail:MAC_DEVELOPER_TOOLS_MISSING_MESSAGE};
  const run=await spawnBounded([python,'scripts/agentstoz-maintainer.py','run','--root',input.worktree,'--profile',input.profile,
    '--check',input.check,'--run-id',input.runId],input.worktree,env,60*60_000);
  let entry:any=null;
  try{
    const report=JSON.parse(readFileSync(join(input.worktree,'.agentstoz/maintainer/runs',input.runId,'report.json'),'utf8'));
    entry=Array.isArray(report?.checks)?report.checks.find((c:any)=>c?.id===input.check):null;
  }catch{}
  if(!entry)return {id:input.check,state:run.code===null?'interrupted':'unknown',reason:run.code===null?'timeout':'report-missing',
    exitCode:run.code,tail:(run.stderr||run.stdout).slice(-TESTER_SHARD_TAIL_CHARS)};
  return {id:input.check,state:CHECK_STATES.has(entry.state)?entry.state:'unknown',
    ...(typeof entry.reason==='string'?{reason:entry.reason.slice(0,120)}:{}),
    ...(typeof entry.durationSeconds==='number'?{durationSeconds:entry.durationSeconds}:{}),
    ...(typeof entry.exitCode==='number'||entry.exitCode===null?{exitCode:entry.exitCode}:{}),
    // The runner's digest names the failed test and its reason; an older runner has only the output.
    ...(entry.state!=='passed'&&typeof entry.failure==='string'&&entry.failure?{tail:entry.failure.slice(0,TESTER_SHARD_TAIL_CHARS)}
      :typeof entry.output==='string'&&entry.output?{tail:entry.output.slice(-TESTER_SHARD_TAIL_CHARS)}:{})};
}
export async function removeTesterTree(path:string):Promise<void>{rmSync(path,{recursive:true,force:true});}
