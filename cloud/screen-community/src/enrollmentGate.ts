import {demand,fingerprint} from './protocol';
import type {RegistryStore} from './store';

/**
 * Who may ask to join: the community owner's choice, changed only by an admin's signed `enrollment-mode`.
 * Absent means `open`, today's behavior, so a deployed community is unchanged until an admin turns it to `invite-only`.
 * Invite-only refuses a public request (v2 `prepare`, v1 `entry`) that carries no invite before anything is queued or announced;
 * a current member updating its own plan, a v1 `join` with an admin's code and a ticketed `auto-join` are already invited.
 */
export type EnrollmentMode='open'|'invite-only';
export const ENROLLMENT_MODES:readonly EnrollmentMode[]=['open','invite-only'];
export interface EnrollmentSetting {mode:EnrollmentMode;revision:number;changedAt:number|null}
export const enrollmentSettingKey=(communityId:string)=>`access-enrollment:${communityId}`;
export function enrollmentSetting(store:RegistryStore,communityId:string):EnrollmentSetting{
  const saved=store.get<EnrollmentSetting>(enrollmentSettingKey(communityId));
  return saved&&ENROLLMENT_MODES.includes(saved.mode)?saved:{mode:'open',revision:0,changedAt:null};
}

/** Per signing key, plus a larger ceiling for the whole community: a flood from other keys cannot use up one key's turn. */
export const ENROLLMENT_REQUESTS_PER_KEY=6,ENROLLMENT_REQUESTS_PER_COMMUNITY=120;
/**
 * The v1 `entry` path keeps its old community ceiling: every new v1 entry is pushed to every admin and its pending list
 * rotates instead of refusing, so a larger ceiling there would multiply the admins' alerts (2026-11-10 review).
 */
export const LEGACY_ENTRY_REQUESTS_PER_COMMUNITY=6;
/**
 * Counts one enrollment request of `requester` (its proof key) this minute. `prefix` keeps the community counter's existing
 * key name. It runs inside the caller's transaction, so a request refused later in it gives its count back.
 * `fresh`: the request would add a new pending request (a queue slot and an admin alert). Only those spend the community's
 * `ceiling`: one re-sent for a request already queued spends only its own key's turn, so keys re-sending their queued
 * requests cannot use up the ceiling for everyone else (2026-11-10 review: twenty keys did, six times a minute each).
 */
export function spendEnrollmentBudget(store:RegistryStore,prefix:string,communityId:string,requester:string,now:number,
  {fresh,ceiling=ENROLLMENT_REQUESTS_PER_COMMUNITY}:{fresh:boolean;ceiling?:number}):void{
  const minute=Math.floor(now/60_000),community=`${prefix}:${communityId}:${minute}`,own=`${prefix}-key:${communityId}:${fingerprint(requester)}:${minute}`;
  const total=store.get<number>(community)??0,mine=store.get<number>(own)??0;
  demand(mine<ENROLLMENT_REQUESTS_PER_KEY&&(!fresh||total<ceiling),'RATE_LIMITED');
  if(fresh)store.put(community,total+1,now+120_000);
  store.put(own,mine+1,now+120_000);
}
