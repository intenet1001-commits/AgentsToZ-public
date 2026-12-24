import {normalizeUserProfileSave, UserProfileError} from './userProfileContract';
export type UserProfileConversationRequest =
  | {operation:'prepare'; ruleKey:string; title:string; body:string; scope:'project'|'all-projects'|'unspecified'; lifetime:'session'|'persistent'|'until'|'unspecified'; sharing?:'device'|'community'|'unspecified'; expiresAt?:string; entryId?:string}
  | {operation:'confirm'; reviewId:string; userReply:string}
  | {operation:'dismiss'; reviewId:string};
function fail(code:string):never{throw new UserProfileError(code);}
export function normalizeUserProfileConversation(value:unknown):UserProfileConversationRequest {
  if(!value||typeof value!=='object'||Array.isArray(value))fail('USER_PROFILE_INVALID_INPUT');
  const row=value as Record<string,unknown>;
  const keys=row.operation==='prepare'?['operation','ruleKey','title','body','scope','lifetime','expiresAt','entryId','sharing']
    :row.operation==='confirm'?['operation','reviewId','userReply']:row.operation==='dismiss'?['operation','reviewId']:[];
  if(!keys.length||Reflect.ownKeys(row).some(k=>typeof k!=='string'||!keys.includes(k)))fail('USER_PROFILE_INVALID_INPUT');
  if(row.operation==='prepare'){
    if(row.sharing!==undefined&&!['device','community','unspecified'].includes(String(row.sharing)))fail('USER_PROFILE_INVALID_INPUT');
    if(!['project','all-projects','unspecified'].includes(String(row.scope))||!['session','persistent','until','unspecified'].includes(String(row.lifetime))
      ||typeof row.ruleKey!=='string'||!/^[a-z][a-z0-9:._-]{0,119}$/.test(row.ruleKey)
      ||(row.lifetime==='until')!==(row.expiresAt!==undefined))fail('USER_PROFILE_INVALID_INPUT');
    // Reuse the canonical entry validation without trusting caller-supplied identity or timestamps.
    const entry=normalizeUserProfileSave({expectedRevision:'0',entries:[{id:row.entryId??'00000000-0000-4000-8000-000000000001',title:row.title,body:row.body,
      scope:'all-projects',projectMemoryId:null,state:'active',origin:'user-confirmed',updatedAt:new Date(0).toISOString(),ruleKey:row.ruleKey,
      ...(row.expiresAt===undefined?{}:{expiresAt:row.expiresAt})}]}).entries[0]!;
    return {operation:'prepare',ruleKey:entry.ruleKey!,title:entry.title,body:entry.body,scope:row.scope as 'project'|'all-projects'|'unspecified',
      lifetime:row.lifetime as 'session'|'persistent'|'until'|'unspecified',...(row.sharing?{sharing:row.sharing as 'device'|'community'|'unspecified'}:{}),...(entry.expiresAt?{expiresAt:entry.expiresAt}:{}),...(row.entryId?{entryId:entry.id}:{})};
  }
  if(typeof row.reviewId!=='string'||!/^[0-9a-f-]{36}$/.test(row.reviewId))fail('USER_PROFILE_INVALID_INPUT');
  if(row.operation==='dismiss')return {operation:'dismiss',reviewId:row.reviewId};
  if(typeof row.userReply!=='string'||!row.userReply.trim()||!row.userReply.isWellFormed()||new TextEncoder().encode(row.userReply).byteLength>1024
    ||/[\x00-\x1f\x7f]/.test(row.userReply))fail('USER_PROFILE_CONFIRMATION_REQUIRED');
  if (/^(아니|아뇨|취소|저장하지|no\b|cancel\b|don['’]t\b)/i.test(row.userReply.trim())) fail('USER_PROFILE_CONFIRMATION_REQUIRED');
  return {operation:'confirm',reviewId:row.reviewId,userReply:row.userReply.trim()};
}
