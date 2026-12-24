import {randomUUID} from 'node:crypto';
import {normalizeUserProfileSave, UserProfileError, type UserProfileEntry, type UserProfileSave, type UserProfileSnapshot} from './userProfileContract';

import {normalizeUserProfileConversation} from './userProfileConversationContract';
function fail(code:string):never{throw new UserProfileError(code);}
interface Review {sharing:'device'|'community';connection:string;projectId:string|null;memoryId:string|null;expires:number;save:UserProfileSave;entry:UserProfileEntry;attempted:boolean;result?:{saved:true;revision:string;entry:UserProfileEntry;sharing:'device'|'community'}}
export const USER_PROFILE_REVIEW_TTL_MS=10*60_000;
/** Bounded, ephemeral reviews. No prompt history, confirmation reply, or unconfirmed inference is written to disk. */
export class UserProfileConversation {
  readonly #reviews=new Map<string,Review>();
  constructor(readonly deps:{read:(sharing?:'device'|'community')=>Promise<UserProfileSnapshot>;save:(save:UserProfileSave, validateBinding:()=>Promise<void>, sharing?:'device'|'community')=>Promise<UserProfileSnapshot>;
    resolve:(projectId:string|null)=>Promise<{memoryId:string|null;name:string}|undefined>;now?:()=>number}){}
  async perform(connection:string,projectId:string|null,value:unknown){
    if(!/^[0-9a-f]{64}$/.test(connection))fail('USER_PROFILE_CONNECTION_REQUIRED');
    const request=normalizeUserProfileConversation(value),now=this.deps.now?.()??Date.now();
    for(const [id,review] of this.#reviews)if(review.expires<=now)this.#reviews.delete(id);
    const project=await this.deps.resolve(projectId);if(!project)fail('USER_PROFILE_SCOPE_UNAVAILABLE');
    if(request.operation==='prepare'){
      if(projectId===null&&request.scope==='project')return {saved:false,clarificationRequired:true,question:'어느 등록 프로젝트에 적용할지 알려 주세요. 프로젝트를 임의로 선택하지 않습니다.'};
      if(request.lifetime==='session')return {saved:false,reviewRequired:false,sessionOnly:true,
        question:'이번 세션에만 적용합니다. 저장된 기본 규칙은 바꾸지 않습니다.'};
      if(request.scope==='unspecified'||request.lifetime==='unspecified'||request.sharing==='unspecified')return {saved:false,reviewRequired:false,clarificationRequired:true,
        question:'이 지시는 이번 세션에만 적용할까요, 이 프로젝트의 앞으로 작업에도 적용할까요, 이 기기의 모든 프로젝트에 적용할까요? 기간도 함께 알려 주세요.'};
      if(request.expiresAt&&Date.parse(request.expiresAt)<=now)fail('USER_PROFILE_INVALID_INPUT');
      const sharing=request.sharing??'device',snapshot=await this.deps.read(sharing),memoryId=request.scope==='project'?project.memoryId:null;
      const matches=snapshot.entries.filter(e=>e.scope===request.scope&&e.projectMemoryId===memoryId
        &&(request.entryId?e.id===request.entryId:e.ruleKey===request.ruleKey));
      if(matches.length>1||(request.entryId&&!matches.length))fail('USER_PROFILE_CONFLICT');
      const before=matches[0]??null;
      const entry:UserProfileEntry={id:before?.id??randomUUID(),title:request.title,body:request.body,scope:request.scope,
        projectMemoryId:memoryId,state:'active',origin:'user-confirmed',updatedAt:new Date(now).toISOString(),ruleKey:request.ruleKey,
        ...(request.expiresAt?{expiresAt:request.expiresAt}:{})};
      const save=normalizeUserProfileSave({expectedRevision:snapshot.revision,entries:before?snapshot.entries.map(e=>e.id===before.id?entry:e):[...snapshot.entries,entry]});
      const current=await this.deps.resolve(projectId);if(!current||current.memoryId!==project.memoryId)fail('USER_PROFILE_SCOPE_UNAVAILABLE');
      if(this.#reviews.size>=32)fail('USER_PROFILE_REVIEW_LIMIT');
      const reviewId=randomUUID(),expires=now+USER_PROFILE_REVIEW_TTL_MS;
      this.#reviews.set(reviewId,{sharing,connection,projectId,memoryId:project.memoryId,expires,save,entry,attempted:false});
      const scopeLabel=request.scope==='project'?`${project.name} 프로젝트`:sharing==='community'?'모든 프로젝트':'이 기기의 모든 프로젝트';
      return {saved:false,reviewRequired:true,reviewId,expiresAt:new Date(expires).toISOString(),expectedRevision:snapshot.revision,
        sharing,before,after:structuredClone(entry),question:`${sharing==='community'?'동의한 커뮤니티 기기 전체와 공유하여 ':''}${scopeLabel}에 ${request.expiresAt?request.expiresAt+'까지':'앞으로 계속'} 다음 규칙을 ${before?'변경':'저장'}할까요?\n${entry.title}: ${entry.body}`};
    }
    const review=this.#reviews.get(request.reviewId);
    if(!review||review.connection!==connection||review.projectId!==projectId)fail('USER_PROFILE_REVIEW_EXPIRED');
    if(project.memoryId!==review.memoryId)fail('USER_PROFILE_SCOPE_UNAVAILABLE');
    if(request.operation==='dismiss'){this.#reviews.delete(request.reviewId);return {saved:false,dismissed:true};}
    if(review.result)return structuredClone(review.result);
    if(review.attempted)fail('USER_PROFILE_RESULT_UNCERTAIN');
    if(review.entry.expiresAt&&Date.parse(review.entry.expiresAt)<=now)fail('USER_PROFILE_REVIEW_EXPIRED');
    // userReply is an attestation by the trusted local conversational agent, not physical-person proof.
    // It must come from the actual current human response, never a quoted historical instruction.
    review.attempted=true;
    const saved=await this.deps.save(review.save,async()=>{
      const current=await this.deps.resolve(projectId);
      if(!current||current.memoryId!==review.memoryId)fail('USER_PROFILE_SCOPE_UNAVAILABLE');
    },review.sharing);
    review.result={saved:true,revision:saved.revision,entry:review.entry,sharing:review.sharing};
    return structuredClone(review.result);
  }
}
