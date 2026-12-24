import {isTauri} from '@tauri-apps/api/core';
import {normalizeWorktreeReview,worktreeRemovalOutcome,WORKTREE_REMOVAL_UNKNOWN_MESSAGE,WORKTREE_REMOVE_PATH,WORKTREE_REVIEW_PATH,
  WORKTREE_REVIEW_READ_FAILED,type WorktreeRemovalOutcome,type WorktreeReview} from './worktreeCleanupRules';

/**
 * 「워크트리 정리 검토」 client (src/WorktreeCleanupReview.tsx). The review is one read; each removal is the existing
 * `/api/git-worktree-remove` (under the project's workspace lock) with the review's HEAD, the ignored-file and registered-project
 * protections, and the person's 「머지된 브랜치도 지우기」 choice. A removal whose answer is lost is reported as unknown and never sent again.
 */
const apiBase=()=>isTauri()?'http://127.0.0.1:3001':'';

export class WorktreeReviewError extends Error {
  constructor(message:string,readonly code:string|null=null){super(message);this.name='WorktreeReviewError';}
}
export type WorktreeReviewLoader=(folderPath:string,signal?:AbortSignal)=>Promise<WorktreeReview>;
export const loadWorktreeReview:WorktreeReviewLoader=async(folderPath,signal)=>{
  // The person's 「중지」 or two minutes, whichever comes first (no AbortSignal.any: older WebKit lacks it).
  const controller=new AbortController(),stop=()=>controller.abort();
  const timer=setTimeout(stop,120_000);signal?.addEventListener('abort',stop,{once:true});
  try{
    const response=await fetch(`${apiBase()}${WORKTREE_REVIEW_PATH}`,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({folderPath}),signal:controller.signal});
    const data=await response.json().catch(()=>null) as {success?:unknown;error?:unknown;code?:unknown}|null;
    if(!response.ok||data?.success!==true)throw new WorktreeReviewError(WORKTREE_REVIEW_READ_FAILED,typeof data?.code==='string'?data.code:null);
    return normalizeWorktreeReview(data);
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',stop);}
};

export interface WorktreeRemovalRequest {folderPath:string;worktreePath:string;expectedHead:string|null;deleteMergedBranch:boolean}
export type WorktreeRemover=(input:WorktreeRemovalRequest)=>Promise<WorktreeRemovalOutcome>;
export const removeReviewedWorktree:WorktreeRemover=async input=>{
  let response:Response;
  try{
    response=await fetch(`${apiBase()}${WORKTREE_REMOVE_PATH}`,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({folderPath:input.folderPath,worktreePath:input.worktreePath,protectIgnored:true,protectRegistered:true,deleteMergedBranch:input.deleteMergedBranch,
        ...(input.expectedHead?{expectedHead:input.expectedHead}:{})}),
      signal:AbortSignal.timeout(120_000)});
  }catch{return {state:'unknown',message:WORKTREE_REMOVAL_UNKNOWN_MESSAGE};}
  return worktreeRemovalOutcome(response.status,await response.json().catch(()=>null));
};

export interface WorktreeCleanupRequesters {review:WorktreeReviewLoader;remove:WorktreeRemover}
export const defaultWorktreeCleanupRequesters:WorktreeCleanupRequesters={review:loadWorktreeReview,remove:removeReviewedWorktree};
