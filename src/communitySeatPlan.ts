/**
 * The seat screen's arithmetic (PLAN 4-3, 2026-11-29): the first seats proposed from the names people already use, and the
 * exact writes each button sends. Browser-safe; the writes go through the app's Touch ID command (src-tauri/src/community_seat_write.rs).
 */
import type {CommunitySeat,CommunitySeatReply} from './communitySeniorLease';
import {communityDeviceShortName} from './workroomDeviceLabel';

export interface SeatMember {deviceId:string;name:string;
  /** Can lead 전체방 (a Mac); Windows and Linux are never 선임, as the database also says. */
  canLead:boolean}
export interface SeatWrite {operation:'seat-create'|'seat-assign'|'seat-vacate'|'seat-remove'|'seat-alias'|'senior-candidates'|'hall-schedule-save';args:Record<string,unknown>}
export interface SeatProposal {number:number;alias:string|null;deviceId:string;name:string}

/** 「3호-회사」→ 3, 「회사」; 「1호」→ 1. A name with no seat number proposes nothing. */
export function seatFromName(name:string):{number:number;alias:string|null}|null{
  const m=/^(\d{1,2})\s*호(?:\s*[-·:]\s*|\s+)?(.*)$/.exec(communityDeviceShortName(name));
  if(!m)return null;
  const number=Number(m[1]);if(number<1||number>99)return null;
  const alias=m[2]!.trim().slice(0,40);
  return {number,alias:alias||null};
}
/**
 * The first seats, for the person to confirm: one per device whose name carries a number no other device's name carries.
 * Two devices that both say 「3호」 are left out — the person seats them by hand.
 */
export function proposeSeats(members:readonly SeatMember[],existing:readonly CommunitySeat[],retired:readonly {deviceId:string}[]=[]):{proposals:SeatProposal[];clashes:string[]}{
  // A device moved out of its seat was moved out on purpose: it is never proposed again.
  const taken=new Set(existing.map(s=>s.number)),seated=new Set([...existing.flatMap(s=>s.deviceId?[s.deviceId]:[]),...retired.map(r=>r.deviceId)]);
  const byNumber=new Map<number,{member:SeatMember;alias:string|null}[]>();
  for(const member of members){
    if(seated.has(member.deviceId))continue;
    const seat=seatFromName(member.name);if(!seat||taken.has(seat.number))continue;
    byNumber.set(seat.number,[...(byNumber.get(seat.number)??[]),{member,alias:seat.alias}]);
  }
  const proposals:SeatProposal[]=[],clashes:string[]=[];
  for(const [number,list] of [...byNumber].sort((a,b)=>a[0]-b[0])){
    if(list.length>1){clashes.push(`${number}호: ${list.map(l=>communityDeviceShortName(l.member.name)).join(', ')}`);continue;}
    const {member,alias}=list[0]!;
    proposals.push({number,alias,deviceId:member.deviceId,name:member.name});
  }
  return {proposals,clashes};
}
export const createWrites=(proposals:readonly SeatProposal[]):SeatWrite[]=>proposals.map(p=>({operation:'seat-create',args:{number:p.number,alias:p.alias,deviceId:p.deviceId}}));
/** Every change of an existing seat names who the person saw in it, so a seat that changed meanwhile is not overwritten. */
export const assignWrite=(seat:CommunitySeat,deviceId:string):SeatWrite=>({operation:'seat-assign',args:{seatId:seat.seatId,expectedDeviceId:seat.deviceId,deviceId}});
export const vacateWrite=(seat:CommunitySeat):SeatWrite=>({operation:'seat-vacate',args:{seatId:seat.seatId,expectedDeviceId:seat.deviceId}});
export const removeWrite=(seat:CommunitySeat):SeatWrite=>({operation:'seat-remove',args:{seatId:seat.seatId,expectedDeviceId:seat.deviceId}});
export const aliasWrite=(seat:CommunitySeat,alias:string):SeatWrite=>({operation:'seat-alias',args:{seatId:seat.seatId,expectedDeviceId:seat.deviceId,alias:alias.trim().slice(0,40)||null}});
export const addWrite=(number:number,alias:string,deviceId:string|null):SeatWrite=>({operation:'seat-create',args:{number,alias:alias.trim().slice(0,40)||null,deviceId}});
export const candidatesWrite=(reply:CommunitySeatReply,seatIds:readonly string[]):SeatWrite=>({operation:'senior-candidates',args:{expectedRevision:reply.senior.revision,seatIds:[...seatIds]}});
/** A seat whose device cannot lead is never offered as a 선임 candidate. */
export function candidateChoices(reply:CommunitySeatReply,members:readonly SeatMember[]):CommunitySeat[]{
  const lead=new Map(members.map(m=>[m.deviceId,m.canLead]));
  return reply.seats.filter(s=>s.deviceId!==null&&lead.get(s.deviceId)===true);
}
