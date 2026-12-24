import type {CommunityJoinTicket} from './accessRegistry';

/** consumed: the backend burnt exactly this ticket now. refused: it is unknown, used, expired or for another plan. */
export type JoinTicketOutcome='consumed'|'refused'|'unavailable';
export const JOIN_TICKET_TIMEOUT_MS=5_000;

/**
 * The backend half of an `auto-join` (Revision 6 of docs/design/community-desktop-trust-2026-11-03.md): one call to
 * `portmgr_consume_community_join_ticket` with the project's publishable key, so no secret moves to Cloudflare. Only a
 * literal `true` admits; anything unexpected is `unavailable`, never a guess. A redirect is not followed (workerd has no
 * `redirect:'error'`, so `manual` makes it a non-2xx answer).
 */
export async function consumeJoinTicket(fetcher:(input:string,init:RequestInit)=>Promise<Response>,url:string|undefined,key:string|undefined,
  ticket:CommunityJoinTicket,timeoutMs=JOIN_TICKET_TIMEOUT_MS):Promise<JoinTicketOutcome>{
  const base=supabaseBase(url);if(!base||!key||!/^[A-Za-z0-9._-]{20,1024}$/.test(key))return 'unavailable';
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
    const response=await fetcher(`${base}/rest/v1/rpc/portmgr_consume_community_join_ticket`,{method:'POST',redirect:'manual',signal:controller.signal,
      headers:{apikey:key,'content-type':'application/json',accept:'application/json'},
      body:JSON.stringify({p_ticket:ticket.ticketId,p_profile:ticket.profileId,p_digest:ticket.digest})});
    if(!response.ok)return 'unavailable';
    const value:unknown=await response.json();
    return value===true?'consumed':value===false?'refused':'unavailable';
  }catch{return 'unavailable';}
  finally{clearTimeout(timer);}
}
/** An https origin with no path, query or credentials; anything else is not a backend this Worker talks to. */
export function supabaseBase(url:string|undefined):string|null{
  if(!url)return null;
  try{const parsed=new URL(url);
    if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.search||parsed.hash||(parsed.pathname!=='/'&&parsed.pathname!==''))return null;
    return parsed.origin;}catch{return null;}
}
