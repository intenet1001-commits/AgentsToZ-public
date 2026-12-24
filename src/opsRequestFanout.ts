import {createHash} from 'node:crypto';
import {communityDeviceLastSeen,communityDeviceStale} from './communityDeviceLiveness';
import {OPS_REQUEST_MAX_TEXT_BYTES,OpsRequestError,opsRequestId,opsRequestText,type OpsRequestReceipt} from './opsRequestProtocol';
import {unavailableOpsReceiverPlatform,type CommunityDevicePlatform} from './communityDevicePlatform';
import type {OpsSentFanoutSkip} from './opsSentLedgerModel';

/**
 * One question to every community OPS (2026-11-05: 「커뮤니티의 OPS들에게 물으면 각 기기 OPS가 자기 장기기억으로 답해야」).
 *
 * A fan-out is N ordinary `ops-request-v1` tasks, one per device, so every receiver guard, queue limit, receipt and
 * worker prompt stays the same. Each request ID derives from the fan-out ID and original endpoint. The sender's ledger
 * binds those endpoints to their device identities across restarts. A retry keeps the original request IDs and targets.
 */
export const OPS_FANOUT_HEADER='[모든 OPS에 묻는 질문 · 읽기 전용으로 답해 주세요]\n';
/** The community's own per-sender pending limit is what a wider fan-out would hit first; keep every device's task admissible. */
export const OPS_FANOUT_MAX_DEVICES=8;

/** UUID version 8 (RFC 9562 custom) from sha256: distinct per device, stable across retries, accepted by `opsRequestId`. */
export function deriveFanoutRequestId(fanoutId:string,endpointId:string):string{
  const hash=createHash('sha256').update(`agentstoz.ops-fanout/v1\0${fanoutId}\0${endpointId}`).digest();
  hash[6]=(hash[6]!&0x0f)|0x80;hash[8]=(hash[8]!&0x3f)|0x80;
  const hex=hash.subarray(0,16).toString('hex');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20,32)}`;
}

/** The question keeps the natural-language rule; the fixed header keeps the receiver's same-text check true on retry. */
export function opsFanoutText(question:unknown):string{
  const text=OPS_FANOUT_HEADER+opsRequestText(question,OPS_REQUEST_MAX_TEXT_BYTES-new TextEncoder().encode(OPS_FANOUT_HEADER).length);
  return opsRequestText(text);
}

export interface OpsFanoutDevice {endpointId:string;deviceId:string;displayName:string;kind:'ops'|'project';lastSeenAt?:string|null;
  platform?:CommunityDevicePlatform|null;opsReceiveReady?:true}
export interface OpsFanoutFailure {code:string;error:string;outcome:'not-sent'|'answered'|'unknown'}
export interface OpsFanoutRecipient {endpointId:string;deviceId:string;displayName:string}
export interface OpsFanoutEntry extends OpsFanoutRecipient {requestId:string;receipt?:OpsRequestReceipt;error?:OpsFanoutFailure}
export interface OpsFanoutSkip {endpointId:string;deviceId:string;displayName:string;reason:'no-ops'|'not-mac'|'stale'|'limit';message:string}
export interface OpsFanoutPlan {recipients:OpsFanoutRecipient[];skipped:OpsSentFanoutSkip[]}
export interface OpsFanoutDependencies {
  /** One existing per-device call (submit, or wait on the derived ID) that throws the existing coded errors. */
  submit(endpointId:string,requestId:string,text:string,expectedDeviceId:string):Promise<OpsRequestReceipt>;
  wait(endpointId:string,requestId:string,timeoutMs:number,expectedDeviceId:string):Promise<OpsRequestReceipt>;
  failure(operation:'submit'|'wait',error:unknown):OpsFanoutFailure;
}
const PENDING=new Set(['queued','starting','running']);
const SKIP_TEXT:Record<OpsFanoutSkip['reason'],string>={
  'no-ops':'이 기기는 OPS를 공개하지 않아 보내지 않았습니다.',
  'not-mac':'현재 OPS 수신 경로가 없어 이 기기에는 보내지 않았습니다.',
  stale:'최근 30분 동안 연결 기록이 없어 보내지 않았습니다.',
  limit:`한 번에 ${OPS_FANOUT_MAX_DEVICES}대까지 묻습니다. 이 기기는 endpointIds로 따로 물어보세요.`,
};
const row=(d:OpsFanoutDevice)=>({endpointId:d.endpointId,deviceId:d.deviceId,displayName:d.displayName});
function summary(entries:OpsFanoutEntry[]){
  const answered=entries.filter(e=>e.receipt&&!PENDING.has(e.receipt.state)).length,pending=entries.filter(e=>e.receipt&&PENDING.has(e.receipt.state)).length;
  return {answered,pending,errors:entries.length-answered-pending,
    // The caller repeats wait only for these; an error entry is decided by its own outcome, never by repeating the fan-out.
    waitAgain:pending>0};
}

/** Choose the first recipients before the delivery ledger commits. A retry reuses the committed selection. */
export function planOpsFanout(input:{endpointIds?:string[];devices:readonly OpsFanoutDevice[]},now:number):OpsFanoutPlan{
  const skipped:OpsFanoutSkip[]=[];
  let candidates:OpsFanoutDevice[];
  if(input.endpointIds){
    // Named devices must all be current members: a wrong name sends nothing rather than a partial set.
    const missing=input.endpointIds.filter(id=>!input.devices.some(d=>d.endpointId===id));
    if(missing.length)throw new OpsRequestError('OPS_REQUEST_TARGET','기기 목록에서 현재 참여한 상대 기기를 다시 선택하세요.');
    candidates=input.endpointIds.map(id=>input.devices.find(d=>d.endpointId===id)!);
  }else candidates=[...input.devices];
  const recipients:OpsFanoutRecipient[]=[];
  for(const device of candidates){
    const notMac=unavailableOpsReceiverPlatform(device.platform,device.opsReceiveReady);
    const reason=device.kind!=='ops'?'no-ops':notMac?'not-mac':!input.endpointIds&&communityDeviceStale(device.lastSeenAt,now)?'stale':recipients.length>=OPS_FANOUT_MAX_DEVICES?'limit':null;
    if(reason)skipped.push({...row(device),reason,message:reason==='stale'?`${SKIP_TEXT.stale} (${communityDeviceLastSeen(device.lastSeenAt!,now)})`
      :reason==='not-mac'?`${notMac}라 ${SKIP_TEXT['not-mac']}`:SKIP_TEXT[reason]});
    else recipients.push(row(device));
  }
  return {recipients,skipped};
}

/** A failure to reach one original recipient does not prevent the others from receiving the same question. */
export async function askCommunityOps(deps:OpsFanoutDependencies,input:{fanoutId:string;question:string;plan:OpsFanoutPlan}){
  const text=opsFanoutText(input.question);
  const devices=await Promise.all(input.plan.recipients.map(async(device):Promise<OpsFanoutEntry>=>{
    const requestId=deriveFanoutRequestId(input.fanoutId,device.endpointId);
    try{return {...device,requestId,receipt:await deps.submit(device.endpointId,requestId,text,device.deviceId)};}
    catch(error){return {...device,requestId,error:deps.failure('submit',error)};}
  }));
  return {fanoutId:input.fanoutId,devices,skipped:input.plan.skipped,...summary(devices),
    ...(devices.length?{}:{message:'물을 수 있는 OPS 기기가 없습니다. 커뮤니티 기기 목록과 각 기기의 연결 상태를 확인하세요.'})};
}

/** Preserve original fan-out addresses for IDs and output. A new endpoint may read
 * the receipt only after the local ledger binds it to the same current OPS device. */
export async function waitCommunityOps(deps:OpsFanoutDependencies,input:{
  fanoutId:string;endpointIds:string[];timeoutMs:number;devices:readonly OpsFanoutDevice[];
  originalRecipients?:readonly OpsFanoutRecipient[];
}){
  const devices=await Promise.all(input.endpointIds.map(async(endpointId):Promise<OpsFanoutEntry>=>{
    const requestId=deriveFanoutRequestId(input.fanoutId,endpointId);
    const original=input.originalRecipients?.find(recipient=>recipient.endpointId===endpointId);
    let current=input.devices.find(device=>device.endpointId===endpointId);
    if(input.originalRecipients){
      if(!original)current=undefined;
      else if(current?.kind!=='ops'||current.deviceId!==original.deviceId){
        const candidates=input.devices.filter(device=>device.kind==='ops'&&device.deviceId===original.deviceId);
        current=candidates.length===1?candidates[0]:undefined;
      }
    }
    const base=original??(current?row(current):{endpointId,deviceId:'',displayName:''});
    if(!current)return {...base,requestId,error:deps.failure('wait',new OpsRequestError('OPS_REQUEST_TARGET','처음 물은 기기의 현재 OPS 연결을 확인하지 못했습니다.'))};
    try{return {...base,requestId,receipt:await deps.wait(current.endpointId,requestId,input.timeoutMs,current.deviceId)};}
    catch(error){return {...base,requestId,error:deps.failure('wait',error)};}
  }));
  return {fanoutId:input.fanoutId,devices,...summary(devices)};
}

/** Tool input: 1-8 distinct endpoint UUIDs. */
export function opsFanoutEndpointIds(value:unknown):string[]{
  if(!Array.isArray(value)||value.length<1||value.length>OPS_FANOUT_MAX_DEVICES)throw new OpsRequestError('OPS_REQUEST_INVALID',`기기는 1-${OPS_FANOUT_MAX_DEVICES}대를 고르세요.`);
  const ids=value.map(opsRequestId);
  if(new Set(ids).size!==ids.length)throw new OpsRequestError('OPS_REQUEST_INVALID','같은 기기를 두 번 고르지 마세요.');
  return ids;
}
