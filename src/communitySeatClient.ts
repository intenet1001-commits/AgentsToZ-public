import {invoke} from '@tauri-apps/api/core';
import {communityControlRequest} from './agentDialogueControlClient';
import {isTauri} from './lib/env';
import {normalizeCommunitySeatReply,type CommunitySeatFreshRead,type CommunitySeatReply} from './communitySeniorLease';
import type {HallReportSchedule} from './hallReportSchedule';
import type {SeatWrite} from './communitySeatPlan';

/**
 * The seats as the database has them now (not the lease loop's last answer), and whether this run can change them.
 * `freshRead` says what the fresh read found (src/communitySeniorLease.ts `freshCommunitySeatRead`); absent from an older
 * sidecar, which a caller that must not guess (반납 점검) treats as unconfirmed.
 */
export async function readCommunitySeats():Promise<{seats:CommunitySeatReply|null;canWrite:boolean;freshRead?:CommunitySeatFreshRead}>{
  const r=await communityControlRequest({operation:'seats',fresh:true});
  const freshRead=r.freshRead==='read'||r.freshRead==='outside'||r.freshRead==='malformed'?r.freshRead as CommunitySeatFreshRead:undefined;
  return {seats:normalizeCommunitySeatReply(r.seats),canWrite:r.canWrite===true,...(freshRead?{freshRead}:{})};
}
export async function readHallReportSchedule():Promise<HallReportSchedule|null>{
  const response=await communityControlRequest({operation:'hall-schedule'});
  return response.schedule as HallReportSchedule|null;
}
export const SEAT_WRITE_APP_ONLY='자리는 설치한 AgentsToZ 앱에서 Touch ID나 Mac 암호로 확인한 뒤에만 바꿀 수 있습니다.';
/**
 * One Touch ID for the whole batch, then each write in order (src-tauri/src/community_seat_write.rs). `done` writes were made;
 * `failed` says why the next one was not.
 */
export async function writeCommunitySeats(writes:readonly SeatWrite[]):Promise<{done:number;failed:{code:string;error:string}|null;seats:CommunitySeatReply|null}>{
  if(!isTauri()||String(import.meta.env.DEV)==='true')throw new Error(SEAT_WRITE_APP_ONLY);
  // A Tauri command rejects with its Err string, not an Error: keep that sentence (Touch ID cancelled, timed out, …) for the screen.
  let r:{done:number;failed?:{code:string;error:string};seats:unknown};
  try{r=await invoke('community_seat_write',{writes});}
  catch(error){throw new Error(typeof error==='string'&&error.trim()?error:error instanceof Error?error.message:`자리를 바꾸지 못했습니다. ${String(error)}`);}
  return {done:Number.isSafeInteger(r?.done)?r.done:0,failed:r?.failed&&typeof r.failed.error==='string'?r.failed:null,seats:normalizeCommunitySeatReply(r?.seats)};
}
