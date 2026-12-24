import {copyFileSync,existsSync,lstatSync,mkdirSync,rmSync,statSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import type {DeviceGitRunner} from './deviceGitRunner';

/**
 * 커밋 안 한 작업 스냅샷 (설계 §2.3). Two commits that never touch the person's work tree, index, HEAD or branches:
 *   I = the staged state  (a copy of the index → write-tree → commit-tree, parent HEAD)
 *   W = the working state (another copy → `add -A` → write-tree → commit-tree, parents HEAD and I)
 * Pushing W carries I. Only loose objects are added to `.git/objects`; nothing else under `.git` changes.
 *
 * Not used: `git stash create`, which refreshes the real index. Both temporary index files live under the backup's
 * own scratch folder and are removed afterwards.
 *
 * Snapshot objects depend on content, parents and identity. Each dated backup points at them using its own refs.
 * The legacy time and messages are needed only to reproduce an interrupted backup made by an older version.
 */
export const WIP_FILE_LIMIT_BYTES=95*1024*1024;
export const WIP_TOTAL_LIMIT_BYTES=500*1024*1024;
export const WIP_FILE_COUNT_LIMIT=50_000;

export type WipSkipCode='WIP_FILTERS'|'WIP_LFS'|'WIP_CONFLICTED'|'WIP_FILE_TOO_LARGE'|'WIP_TOO_LARGE'|'WIP_TOO_MANY_FILES'|'WIP_UNREADABLE'|'WIP_MISSING_WORKTREE';
export interface WipSnapshot {index:string;wip:string;tree:string;head:string|null}
export interface WipIdentity {name:string;email:string;source:'person'|'fallback'}
/** Used only when the repository and the person set no identity: hidden refs are never deployed. */
export const WIP_FALLBACK_IDENTITY:WipIdentity={name:'AgentsToZ Backup',email:'backup@agentstoz.invalid',source:'fallback'};

export interface SnapshotInput {
  worktreePath:string;
  /** A folder this backup owns; it is created and removed here. */
  scratchDir:string;
  identity:WipIdentity;
  /** Only for resending the exact objects recorded by the older snapshot format. */
  legacy?:{backupId:string;createdAt:string};
  /** Configured filter or LFS (from the scan): `git add` would run a clean filter, so no snapshot. */
  filters?:boolean;lfs?:boolean;
  limits?:{fileBytes?:number;totalBytes?:number;files?:number};
}

const SHA=/^[0-9a-f]{40,64}$/;
const COMMAND_MS=120_000;

function gitDate(iso:string):string{
  const ms=Date.parse(iso);if(!Number.isFinite(ms))throw new Error('snapshot time');
  return `${Math.floor(ms/1000)} +0000`;
}

/** The snapshot, or why it was skipped. Throws only on an unexpected git failure (the caller marks the item failed). */
export async function snapshotWorktree(runner:DeviceGitRunner,input:SnapshotInput):Promise<WipSnapshot|{skipped:WipSkipCode}>{
  if(input.lfs)return {skipped:'WIP_LFS'};
  if(input.filters)return {skipped:'WIP_FILTERS'};
  const cwd=input.worktreePath;
  if(!existsSync(cwd))return {skipped:'WIP_MISSING_WORKTREE'};
  const git=async(args:string[],env?:Record<string,string>,maxOutputBytes?:number)=>runner.text(args,{cwd,env,timeoutMs:COMMAND_MS,maxOutputBytes});
  const limits={fileBytes:input.limits?.fileBytes??WIP_FILE_LIMIT_BYTES,totalBytes:input.limits?.totalBytes??WIP_TOTAL_LIMIT_BYTES,files:input.limits?.files??WIP_FILE_COUNT_LIMIT};

  // Size gate before any object is written: every file `add -A` would hash (modified tracked + untracked, not ignored).
  const candidates=await git(['ls-files','-z','--modified','--others','--exclude-standard'],undefined,64*1024*1024);
  if(candidates.code!==0)return {skipped:'WIP_UNREADABLE'};
  const names=[...new Set(candidates.stdout.split('\0').filter(Boolean))];
  if(names.length>limits.files)return {skipped:'WIP_TOO_MANY_FILES'};
  let total=0;
  for(const name of names){
    let size=0;try{const st=lstatSync(join(cwd,name));size=st.isFile()?st.size:0;}catch{/* deleted: nothing to hash */}
    if(size>limits.fileBytes)return {skipped:'WIP_FILE_TOO_LARGE'};
    total+=size;if(total>limits.totalBytes)return {skipped:'WIP_TOO_LARGE'};
  }

  const headResult=await git(['rev-parse','--verify','-q','HEAD^{commit}']);
  const head=headResult.code===0&&SHA.test(headResult.stdout.trim())?headResult.stdout.trim():null;
  const indexPathResult=await git(['rev-parse','--git-path','index']);
  if(indexPathResult.code!==0||!indexPathResult.stdout.trim())return {skipped:'WIP_UNREADABLE'};
  const realIndex=isAbsolute(indexPathResult.stdout.trim())?indexPathResult.stdout.trim():resolve(cwd,indexPathResult.stdout.trim());

  const scratch=input.scratchDir;
  mkdirSync(scratch,{recursive:true,mode:0o700});
  const stagedIndex=join(scratch,'i.index'),workIndex=join(scratch,'w.index');
  const snapshotDate=gitDate(input.legacy?.createdAt??'2000-01-01T00:00:00Z');
  const messageSuffix=input.legacy?` ${input.legacy.backupId}`:'';
  const identity={GIT_AUTHOR_NAME:input.identity.name,GIT_AUTHOR_EMAIL:input.identity.email,GIT_COMMITTER_NAME:input.identity.name,GIT_COMMITTER_EMAIL:input.identity.email,
    GIT_AUTHOR_DATE:snapshotDate,GIT_COMMITTER_DATE:snapshotDate};
  try{
    const hasIndex=existsSync(realIndex)&&statSync(realIndex).isFile();
    // No index yet (a fresh repository): start empty; git creates the temporary file itself.
    if(hasIndex){copyFileSync(realIndex,stagedIndex);copyFileSync(realIndex,workIndex);}
    const stagedTree=await git(['write-tree'],{GIT_INDEX_FILE:stagedIndex});
    if(stagedTree.code!==0||!SHA.test(stagedTree.stdout.trim()))return {skipped:'WIP_CONFLICTED'};
    const parents=head?['-p',head]:[];
    const indexCommit=await git(['commit-tree',stagedTree.stdout.trim(),...parents,'-m',`agentstoz backup index${messageSuffix}`],identity);
    if(indexCommit.code!==0||!SHA.test(indexCommit.stdout.trim()))throw new Error('commit-tree index');
    const add=await git(['add','-A','--','.'],{GIT_INDEX_FILE:workIndex},1024*1024);
    if(add.code!==0)return {skipped:'WIP_UNREADABLE'};
    const workTree=await git(['write-tree'],{GIT_INDEX_FILE:workIndex});
    if(workTree.code!==0||!SHA.test(workTree.stdout.trim()))return {skipped:'WIP_CONFLICTED'};
    const wip=await git(['commit-tree',workTree.stdout.trim(),...parents,'-p',indexCommit.stdout.trim(),'-m',`agentstoz backup worktree${messageSuffix}`],identity);
    if(wip.code!==0||!SHA.test(wip.stdout.trim()))throw new Error('commit-tree worktree');
    return {index:indexCommit.stdout.trim(),wip:wip.stdout.trim(),tree:workTree.stdout.trim(),head};
  }finally{
    rmSync(scratch,{recursive:true,force:true});
  }
}
