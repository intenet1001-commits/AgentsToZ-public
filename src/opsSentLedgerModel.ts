import {normalizeOpsReceipt,opsRequestId,type OpsRequestReceipt} from './opsRequestProtocol';

export const OPS_VOICE_RECOVERY_AMBIGUOUS='같은 시각에 접수된 요청 중 마지막 요청을 확인할 수 없습니다.';

/**
 * What this Mac sent to other community OPS devices (2026-11-07, 「아젠투지 대화」 창). Shapes and the reading of one row,
 * shared by the sidecar ledger (src/opsSentLedger.ts) and the window. No node imports: the window loads this file.
 *
 * A row is one OPS request (one requestId) or one fan-out (one fanoutId), never a chat line. Its phase says what a person
 * may do next, and none of them sends anything under a new ID.
 */
export type OpsSentOutcome='not-sent'|'answered'|'unknown';
export interface OpsSentFailure {code:string;outcome:OpsSentOutcome;message:string;at:number}
export interface OpsSentRequest {
  kind:'request';requestId:string;endpointId:string;deviceId:string;displayName:string;text:string;
  createdAt:number;updatedAt:number;
  /** The newest receipt any submit, status read or wait returned for this ID. */
  receipt?:OpsRequestReceipt;
  /** Why the submit itself failed. A later receipt outranks it. */
  failure?:OpsSentFailure;
  /** The last status read that failed; cleared by the next receipt. Not-found here is the receiver's definite answer. */
  check?:OpsSentFailure;
  /** Written by a build whose sidecar finishes it by itself (src/opsSentFinisher.ts). Older rows wait for a person. */
  followUp?:true;
  /** An AI on this Mac sent it through the OPS MCP tools (an agent, a bot), not a person in a window (2026-12-16). */
  sentBy?:'ai';
}
export interface OpsSentFanoutDevice {
  endpointId:string;deviceId:string;displayName:string;requestId:string;
  /** The newest receipt the submit or any later read returned. */
  receipt?:OpsRequestReceipt;
  /** How the submit itself failed. Only a submit (the ask) sets it; a read never does. */
  error?:{code:string;error:string;outcome:OpsSentOutcome};
  /**
   * The last read (ask-wait) that failed; cleared by the next receipt. A failed read says only that this check did not
   * answer: it never turns an unknown submit into 「보내지 않음」, and it never settles the device (2026-11-08).
   */
  check?:{code:string;error:string;outcome:OpsSentOutcome;at:number};
}
export interface OpsSentFanoutSkip {endpointId:string;deviceId:string;displayName:string;reason:string;message:string}
export interface OpsSentFanout {
  kind:'fanout';fanoutId:string;question:string;createdAt:number;updatedAt:number;
  devices:OpsSentFanoutDevice[];skipped:OpsSentFanoutSkip[];
  /**
   * The endpoints explicitly selected by the original question. An absent list denotes an unaddressed question.
   * The sender's persisted recipients and device identities govern delivery and retries.
   */
  targets?:string[];
  /** The ask call returned its per-device list. Before that the row is only the write-ahead of a call in flight. */
  asked?:true;
  /** The fan-out as a whole failed (bad targets, or the call itself). Each device's own failure is in `devices`. */
  failure?:OpsSentFailure;
}
export interface OpsSentLedgerPage {requests:OpsSentRequest[];fanouts:OpsSentFanout[]}

const PENDING=new Set(['queued','starting','running','needs-attention']);
/**
 * - `sending`: written before sending and nothing came back (this Mac may have stopped mid-call). Same as unknown.
 * - `pending`: the receiver holds it and has not finished.
 * - `done`: the receiver finished it (completed, failed, or its own unknown).
 * - `not-sent`: refused on this Mac before anything left. The same ID and text may be sent again.
 * - `refused`: the receiver answered with a refusal.
 * - `not-found`: a status read was answered that the receiver holds no task for this ID.
 * - `unknown`: it may have run. Check the same ID; never send it under a new one.
 */
export type OpsSentPhase='sending'|'pending'|'done'|'not-sent'|'refused'|'not-found'|'unknown';
export function opsSentPhase(row:OpsSentRequest):OpsSentPhase{
  if(row.receipt)return PENDING.has(row.receipt.state)?'pending':'done';
  // A 「없음」 read taken before the last submit attempt ended says nothing about that attempt: it may have been admitted after.
  if(row.check?.code==='OPS_REQUEST_NOT_FOUND'&&(!row.failure||row.check.at>=row.failure.at))return 'not-found';
  if(!row.failure)return 'sending';
  return row.failure.outcome==='not-sent'?'not-sent':row.failure.outcome==='answered'?'refused':'unknown';
}
/**
 * After a read that could not reach the other Mac, the window waits this long before reading that row again, and the
 * ledger rewrites the same unreachable check at most this often (its time re-arms the wait) — 2026-11-08.
 */
export const OPS_SENT_UNREACHED_HOLD_MS=30_000;
export const ROOM_POLL_MS=5_000,ROOM_POLL_MID_MS=30_000,ROOM_POLL_SLOW_MS=120_000;
export const ROOM_POLL_FAST_FOR_MS=2*60_000,ROOM_POLL_MID_FOR_MS=30*60_000,ROOM_POLL_UNREACHED_MS=OPS_SENT_UNREACHED_HOLD_MS;
export function roomPollInterval(createdAt:number,now:number):number{
  const age=now-createdAt;
  return age<ROOM_POLL_FAST_FOR_MS?ROOM_POLL_MS:age<ROOM_POLL_MID_FOR_MS?ROOM_POLL_MID_MS:ROOM_POLL_SLOW_MS;
}
/** Share request pacing between the desktop timeline and the host read for a visible mobile room. */
export function roomPollDue(createdAt:number,now:number,lastReadAt:number|undefined,unreachedAt:number|null=null):boolean{
  const lastRead=lastReadAt??Number.NEGATIVE_INFINITY;
  const interval=roomPollInterval(createdAt,now);
  return unreachedAt===null?now-lastRead>=interval:now-Math.max(lastRead,unreachedAt)>=Math.max(interval,ROOM_POLL_UNREACHED_MS);
}
/** A row no later read can change, so the ledger may drop it first and the window stops reading it. */
export function opsSentSettled(row:OpsSentRequest|OpsSentFanout):boolean{
  if(row.kind==='fanout')return row.asked?row.devices.every(d=>d.receipt?!PENDING.has(d.receipt.state):!!d.error&&d.error.outcome!=='unknown')
    :!!row.failure&&row.failure.outcome!=='unknown';
  const phase=opsSentPhase(row);return phase==='done'||phase==='not-sent'||phase==='refused'||phase==='not-found';
}
/** The phases whose row offers 「같은 요청 다시 보내기」: nothing came back that proves the receiver holds it. */
export function opsSentResendable(row:OpsSentRequest):boolean{
  return !row.receipt&&row.text.length>0;
}

const text=(value:unknown,max:number)=>typeof value==='string'&&value.length<=max?value:null;
const time=(value:unknown)=>Number.isSafeInteger(value)&&(value as number)>=0?value as number:null;
const OUTCOMES=new Set<OpsSentOutcome>(['not-sent','answered','unknown']);
function failure(value:unknown):OpsSentFailure|undefined{
  const f=value as Record<string,unknown>|null;
  if(!f||typeof f!=='object')return undefined;
  const code=text(f.code,80),message=text(f.message,2000),at=time(f.at);
  return code!==null&&message!==null&&at!==null&&OUTCOMES.has(f.outcome as OpsSentOutcome)?{code,outcome:f.outcome as OpsSentOutcome,message,at}:undefined;
}
function receipt(value:unknown):OpsRequestReceipt|undefined{
  if(value===undefined)return undefined;try{return normalizeOpsReceipt(value);}catch{return undefined;}
}
/** The window's reading of one ledger answer: a malformed row is dropped, never shown half-read. */
export function normalizeOpsSentPage(value:unknown):OpsSentLedgerPage{
  const v=value as Record<string,unknown>|null;
  const requests=(Array.isArray(v?.requests)?v!.requests:[]).flatMap((item:any):OpsSentRequest[]=>{
    try{
      const requestId=opsRequestId(item.requestId),endpointId=opsRequestId(item.endpointId);
      const deviceId=text(item.deviceId,200),displayName=text(item.displayName,200),body=text(item.text,20_000),createdAt=time(item.createdAt),updatedAt=time(item.updatedAt);
      if(deviceId===null||displayName===null||body===null||createdAt===null||updatedAt===null)return [];
      const r=receipt(item.receipt),f=failure(item.failure),c=failure(item.check);
      return [{kind:'request',requestId,endpointId,deviceId,displayName,text:body,createdAt,updatedAt,...(r?{receipt:r}:{}),...(f?{failure:f}:{}),...(c?{check:c}:{}),
        ...(item.followUp===true?{followUp:true as const}:{})}];
    }catch{return [];}
  });
  const fanouts=(Array.isArray(v?.fanouts)?v!.fanouts:[]).flatMap((item:any):OpsSentFanout[]=>{
    try{
      const fanoutId=opsRequestId(item.fanoutId),question=text(item.question,20_000),createdAt=time(item.createdAt),updatedAt=time(item.updatedAt);
      if(question===null||createdAt===null||updatedAt===null)return [];
      const devices=(Array.isArray(item.devices)?item.devices:[]).slice(0,16).flatMap((d:any):OpsSentFanoutDevice[]=>{
        try{
          const r=receipt(d.receipt);
          const e=d.error&&typeof d.error==='object'&&OUTCOMES.has(d.error.outcome)?{code:String(d.error.code??''),error:String(d.error.error??''),outcome:d.error.outcome as OpsSentOutcome}:undefined;
          const c=d.check&&typeof d.check==='object'&&OUTCOMES.has(d.check.outcome)&&time(d.check.at)!==null
            ?{code:String(d.check.code??''),error:String(d.check.error??''),outcome:d.check.outcome as OpsSentOutcome,at:d.check.at as number}:undefined;
          return [{endpointId:opsRequestId(d.endpointId),deviceId:String(d.deviceId??''),displayName:String(d.displayName??''),requestId:opsRequestId(d.requestId),
            ...(r?{receipt:r}:{}),...(e?{error:e}:{}),...(c?{check:c}:{})}];
        }catch{return [];}
      });
      const skipped=(Array.isArray(item.skipped)?item.skipped:[]).slice(0,32).map((s:any)=>({endpointId:String(s?.endpointId??''),deviceId:String(s?.deviceId??''),
        displayName:String(s?.displayName??''),reason:String(s?.reason??''),message:String(s?.message??'')}));
      const f=failure(item.failure);
      const targets=Array.isArray(item.targets)&&item.targets.length>0&&item.targets.length<=8?item.targets.flatMap((t:unknown)=>{try{return [opsRequestId(t)];}catch{return [];}}):[];
      return [{kind:'fanout',fanoutId,question,createdAt,updatedAt,devices,skipped,...(targets.length?{targets}:{}),...(item.asked===true?{asked:true as const}:{}),...(f?{failure:f}:{})}];
    }catch{return [];}
  });
  return {requests,fanouts};
}

/**
 * The page the 「아젠투지 대화」 window shows. Only a sidecar that runs the follow-up (`finishing`, the installed app's)
 * may let a row say it finishes by itself; elsewhere (a dev server, a fixture) the rows lose `followUp` and keep the
 * same-ID buttons' wording.
 */
export function opsSentPageFromReply(reply:unknown):OpsSentLedgerPage{
  const page=normalizeOpsSentPage(reply);
  if((reply as {finishing?:unknown}|null)?.finishing===true)return page;
  return {...page,requests:page.requests.map(({followUp:_,...request})=>request)};
}
