import {existsSync,readFileSync,realpathSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {contextSessionProjectPath,type ContextSession} from './contextSessionMemoryPath';
import {normalizeContextSurfacePresence,visibleContextSessions} from './contextSessionVisibility';
import {WORKSPACE_LEASE_DIRECTORY,workspaceLeaseKeysForPath,type WorkspaceLease} from './workspaceLease';

/**
 * Server-side evidence for the worktree cleanup review and the removal's re-check (src/worktreeCleanupRules.ts): what runs in
 * a worktree and whether a workspace lock holds it. Reads only — it never takes, recovers or clears a lock.
 */

/** Real path when it exists, else the path without a trailing slash. Session folders may be reported through a symlink. */
export function comparablePath(path:string):string{
  const trimmed=path.length>1?path.replace(/\/+$/,''):path;
  try{return realpathSync(trimmed);}catch{return trimmed;}
}
export function pathInside(child:string,parent:string):boolean{
  return child===parent||child.startsWith(parent.endsWith('/')?parent:parent+'/');
}

/**
 * A lock file on this folder's own directory key (src/workspaceLease.ts: every lease takes it first). Present with any owner,
 * or unreadable, means held: a lock left by a dead job still blocks work and is recovered only by a person in
 * 「도구 및 설정 → 작업공간 잠금 복구」. Absent means no job holds this folder.
 */
export function worktreeDirectoryLeaseHeld(appDataDir:string,worktreePath:string):boolean{
  const keys=workspaceLeaseKeysForPath(worktreePath);
  if(!keys)return existsSync(worktreePath);
  let directory:string;
  try{directory=join(realpathSync(appDataDir),WORKSPACE_LEASE_DIRECTORY);}
  catch(error){return (error as NodeJS.ErrnoException)?.code!=='ENOENT';}
  // The file exists for exactly as long as a job holds the lock (release unlinks it); an owner being written or in an
  // unknown format is still a lock.
  try{readFileSync(join(directory,`${keys.directoryKey}.lock`));return true;}
  catch(error){return (error as NodeJS.ErrnoException)?.code!=='ENOENT';}
}
/**
 * `worktreeDirectoryLeaseHeld`, without the request's own lease. `/api/git-worktree-remove` runs under the lease of its
 * `folderPath` (WORKSPACE_MUTATION_PATH_FIELD), and every lease takes its folder's directory lock first. When that folder is the
 * worktree being removed (a project card registered on a linked worktree), the lock found there is this request's own: holding it
 * already proves no other job holds the folder — another holder, or a lock left by a dead job, would have refused the lease. Any
 * other folder is read as before.
 */
export function worktreeLeaseHeldByOtherJob(appDataDir:string,worktreePath:string,own:Pick<WorkspaceLease,'identity'>|null):boolean{
  if(own){
    const keys=workspaceLeaseKeysForPath(worktreePath);
    if(keys&&keys.canonicalWorkspacePath===own.identity.canonicalWorkspacePath)return false;
  }
  return worktreeDirectoryLeaseHeld(appDataDir,worktreePath);
}

/**
 * Folders of the AI sessions running now, from the dock's 「열린 AI 세션」 rows: a status line written in the last five minutes
 * (`active`) or a surface the app verified open (`live`). An `idle` row is only a capture up to six hours old — that session may
 * have ended long ago — so it never protects a worktree or refuses a removal (the user's own git status still guards its changes).
 */
export function runningSessionFolders(sessions:readonly ContextSession[]):string[]{
  const folders:string[]=[];
  for(const session of visibleContextSessions(sessions)){
    if(session.state!=='active'&&normalizeContextSurfacePresence(session.surfacePresence)!=='live')continue;
    for(const folder of [session.cwd,contextSessionProjectPath(session)])if(typeof folder==='string')folders.push(folder);
  }
  return folders;
}

/**
 * The worktrees that are, or contain, a registered project card's folder (ports.json `folderPath`/`worktreePath`, such as the card
 * 「실행」 registers for a worktree). The review never offers them: removing one there would leave the card pointing at a deleted
 * folder, while the worktree panel's own 「삭제」 removes those cards and writes their deletion markers first.
 */
export function worktreeRegisteredProjects(paths:readonly string[],cards:readonly Record<string,unknown>[]):Set<string>{
  const folders=cards.flatMap(card=>[card.folderPath,card.worktreePath])
    .filter((value):value is string=>typeof value==='string'&&isAbsolute(value)).map(comparablePath);
  const result=new Set<string>();
  for(const path of paths){const root=comparablePath(path);if(folders.some(folder=>pathInside(folder,root)))result.add(path);}
  return result;
}

export const LISTENER_PID_MAX=2_048;
function lsofFields(output:string):string[]{
  if(output&&!/\0\n*$/.test(output))throw new Error('LSOF_INVALID_OUTPUT');
  return output.split('\0').map(field=>field.replace(/^\n+/,'')).filter(Boolean);
}
const pidOf=(value:string)=>/^[1-9]\d{0,9}$/.test(value)?value:null;
/** `lsof -F0p` → the process ids. */
export function parseLsofPids(output:string):string[]{
  const pids=new Set<string>();
  for(const field of lsofFields(output))if(field[0]==='p'){const pid=pidOf(field.slice(1));if(pid)pids.add(pid);}
  if(pids.size>LISTENER_PID_MAX)throw new Error('LSOF_TOO_MANY_PROCESSES');
  return [...pids];
}
/** `lsof -d cwd -F0pfn` → each process's working folder. */
export function parseLsofCwds(output:string):Map<string,string>{
  const result=new Map<string,string>();let pid:string|null=null,descriptor:string|null=null;
  for(const field of lsofFields(output)){
    if(field[0]==='p'){pid=pidOf(field.slice(1));descriptor=null;}
    else if(field[0]==='f')descriptor=field.slice(1);
    else if(field[0]==='n'&&pid&&descriptor==='cwd'){const cwd=field.slice(1);if(isAbsolute(cwd)&&!cwd.endsWith(' (deleted)'))result.set(pid,cwd);}
  }
  return result;
}
/** Working folders of every process listening on a TCP port (a development server, say), this process excluded. Two lsof calls. */
export async function listenerDirectories(run:(args:readonly string[])=>Promise<string>,ownPid=String(process.pid)):Promise<string[]>{
  const pids=parseLsofPids(await run(['-nP','-iTCP','-sTCP:LISTEN','-F0p'])).filter(pid=>pid!==ownPid);
  if(!pids.length)return [];
  return [...parseLsofCwds(await run(['-nP','-a','-p',pids.join(','),'-d','cwd','-F0pfn'])).values()];
}

export interface WorktreeUseSources {
  /** Folders of the Workroom sessions running now. */
  workrooms:readonly string[];
  /** Folders of the AI sessions running now (`runningSessionFolders`). */
  openSessions:readonly string[];
  /** Registered servers whose port is listening now. */
  servers:readonly {folder:string;port:number}[];
  /** Folders of processes listening on a port; null where this Mac cannot tell. */
  listeners:readonly string[]|null;
}
/** Each worktree → what runs in it, as short Korean reasons. */
export function worktreeUseReasons(paths:readonly string[],sources:WorktreeUseSources):Map<string,string[]>{
  const norm=(values:readonly string[])=>values.filter(value=>typeof value==='string'&&isAbsolute(value)).map(comparablePath);
  const workrooms=norm(sources.workrooms),sessions=norm(sources.openSessions),listeners=norm(sources.listeners??[]);
  const servers=sources.servers.filter(server=>isAbsolute(server.folder)).map(server=>({folder:comparablePath(server.folder),port:server.port}));
  const result=new Map<string,string[]>();
  for(const path of paths){
    const root=comparablePath(path),reasons:string[]=[];
    const count=(values:string[])=>values.filter(value=>pathInside(value,root)).length;
    const workroomCount=count(workrooms),sessionCount=count(sessions),listenerCount=count(listeners);
    if(workroomCount)reasons.push(`워크룸 작업 세션 ${workroomCount}개`);
    if(sessionCount)reasons.push(`열린 AI 세션 ${sessionCount}개`);
    const ports=[...new Set(servers.filter(server=>pathInside(server.folder,root)).map(server=>server.port))];
    if(ports.length)reasons.push(`실행 중인 서버(포트 ${ports.join(', ')})`);
    else if(listenerCount)reasons.push(`포트를 연 프로그램 ${listenerCount}개`);
    result.set(path,reasons);
  }
  return result;
}
