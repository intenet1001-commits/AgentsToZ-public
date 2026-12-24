import {supabaseApiKeyHeaders} from './supabaseApiKeyHeaders';

/**
 * The main app's half of Revision 6 auto-join (docs/design/community-desktop-trust-2026-11-03.md): the signed Viewer asks over
 * `main.sock`, the main app's Rust side forwards it here with the remote-control capability, and this Mac's backend key writes
 * one ticket for exactly that profile, device and plan digest. Only the ticket id leaves; the key never does.
 */
export const COMMUNITY_JOIN_TICKET_PATH='/api/community/join-ticket';
export interface CommunityJoinTicketIssue {profileId:string;deviceId:string;digest:string}
export type CommunityJoinTicketAnswer={success:true;ticketId:string}|{success:false;code:CommunityJoinTicketFailure};
/**
 * backend-missing: this backend has no ticket function yet (the migration is not applied) — the Viewer asks for approval
 * instead. not-configured: this Mac holds no backend key. Every other refusal keeps its database code.
 */
export type CommunityJoinTicketFailure='invalid-request'|'not-configured'|'backend-missing'|'rate-limited'|'forbidden'|'backend-unavailable';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parseCommunityJoinTicketIssue(value:unknown):CommunityJoinTicketIssue|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const object=value as Record<string,unknown>,keys=Object.keys(object).sort();
  if(keys.join(',')!=='deviceId,digest,profileId')return null;
  const {profileId,deviceId,digest}=object;
  if(typeof profileId!=='string'||!UUID.test(profileId)||typeof deviceId!=='string'||!UUID.test(deviceId)||typeof digest!=='string'||!/^[0-9a-f]{64}$/.test(digest))return null;
  return {profileId,deviceId,digest};
}

export async function issueCommunityJoinTicket(target:{url:string;serviceRoleKey:string}|null,request:CommunityJoinTicketIssue,
  fetcher:(input:string,init:RequestInit)=>Promise<Response>=(input,init)=>fetch(input,init),timeoutMs=8_000):Promise<CommunityJoinTicketAnswer>{
  if(!target)return {success:false,code:'not-configured'};
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
    const response=await fetcher(`${target.url}/rest/v1/rpc/portmgr_issue_community_join_ticket`,{method:'POST',redirect:'error',signal:controller.signal,
      headers:{...supabaseApiKeyHeaders(target.serviceRoleKey),'content-type':'application/json',accept:'application/json'},
      body:JSON.stringify({p_profile:request.profileId,p_device:request.deviceId,p_digest:request.digest})});
    const text=await response.text();
    if(response.ok){
      let value:unknown;try{value=JSON.parse(text);}catch{return {success:false,code:'backend-unavailable'};}
      return typeof value==='string'&&UUID.test(value)?{success:true,ticketId:value}:{success:false,code:'backend-unavailable'};
    }
    // PostgREST: PGRST202 = no such function (this backend predates the ticket migration).
    if(/PGRST202|Could not find the function/.test(text)||response.status===404)return {success:false,code:'backend-missing'};
    if(text.includes('COMMUNITY_JOIN_RATE_LIMITED'))return {success:false,code:'rate-limited'};
    if(text.includes('COMMUNITY_JOIN_INVALID'))return {success:false,code:'invalid-request'};
    if(text.includes('COMMUNITY_JOIN_FORBIDDEN')||response.status===401||response.status===403)return {success:false,code:'forbidden'};
    return {success:false,code:'backend-unavailable'};
  }catch{return {success:false,code:'backend-unavailable'};}
  finally{clearTimeout(timer);}
}
