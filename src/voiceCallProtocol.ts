import {BeeperError,beeperId,beeperObject,beeperRevision} from './beeperProtocol';
/** Signalling only. These records contain no provider key, audio or executable answer. */
export const VOICE_CALL_PROTOCOL='agentstoz-call-v1' as const;
export const VOICE_CALL_RING_MS=30_000;
export const VOICE_CALL_MAX_MS=15*60_000;
export const VOICE_CALL_CONNECT_MS=45_000;
export interface VoiceCallInvitation {
  protocolVersion:typeof VOICE_CALL_PROTOCOL;callId:string;hostId:string;deviceId:string;
  createdAt:number;expiresAt:number;
  purpose:{kind:'ops-work'}|{kind:'answer-request';attentionRequestId:string;expectedRevision:number};
}
export function normalizeVoiceCallInvitation(value:unknown):VoiceCallInvitation {
  const r=beeperObject(value,['protocolVersion','callId','hostId','deviceId','createdAt','expiresAt','purpose']);
  if(r.protocolVersion!==VOICE_CALL_PROTOCOL)throw new BeeperError('CALL_UNSUPPORTED');
  if(!Number.isSafeInteger(r.createdAt)||!Number.isSafeInteger(r.expiresAt)||(r.createdAt as number)<0||(r.expiresAt as number)<=(r.createdAt as number)||(r.expiresAt as number)-(r.createdAt as number)>VOICE_CALL_RING_MS)throw new BeeperError('CALL_INVALID');
  const p=r.purpose as Record<string,unknown>;let purpose:VoiceCallInvitation['purpose'];
  if(p?.kind==='ops-work'){beeperObject(p,['kind']);purpose={kind:'ops-work'};}
  else if(p?.kind==='answer-request'){beeperObject(p,['kind','attentionRequestId','expectedRevision']);purpose={kind:'answer-request',attentionRequestId:beeperId(p.attentionRequestId),expectedRevision:beeperRevision(p.expectedRevision)};}
  else throw new BeeperError('CALL_INVALID');
  return {protocolVersion:VOICE_CALL_PROTOCOL,callId:beeperId(r.callId),hostId:beeperId(r.hostId),deviceId:beeperId(r.deviceId),createdAt:r.createdAt as number,expiresAt:r.expiresAt as number,purpose};
}
export type VoiceCallState='ringing'|'accepted'|'preparing'|'connecting'|'active'|'ended';
export type VoiceCallEnd='declined'|'expired'|'cancelled'|'busy'|'failed'|'interrupted'|'completed'|'limit';
export interface VoiceCallRecord {
  invitation:VoiceCallInvitation;state:VoiceCallState;revision:number;
  acceptedAt:number|null;voiceSessionId:string|null;ended:VoiceCallEnd|null;
}
export type VoiceCallEvent=
  |{kind:'accept';deviceId:string;expectedRevision:number}
  |{kind:'prepare'}
  |{kind:'connect';voiceSessionId:string}
  |{kind:'audio-active';voiceSessionId:string}
  |{kind:'end';reason:VoiceCallEnd}
  |{kind:'tick'};
export function initialVoiceCall(invitation:unknown):VoiceCallRecord {
  return {invitation:normalizeVoiceCallInvitation(invitation),state:'ringing',revision:1,acceptedAt:null,voiceSessionId:null,ended:null};
}
/** A pure state model. Accept/ringing never prepare a provider or approve a question. */
export function reduceVoiceCall(call:VoiceCallRecord,event:VoiceCallEvent,now:number):VoiceCallRecord {
  if(!Number.isSafeInteger(now)||now<call.invitation.createdAt)throw new BeeperError('CALL_INVALID');
  if(call.state==='ended')return call;
  const end=(reason:VoiceCallEnd):VoiceCallRecord=>({...call,state:'ended',revision:call.revision+1,ended:reason});
  if(call.state==='ringing'&&now>=call.invitation.expiresAt)return end('expired');
  if(call.acceptedAt!==null&&now-call.acceptedAt>=VOICE_CALL_MAX_MS)return end('limit');
  if(call.acceptedAt!==null&&call.state!=='active'&&now-call.acceptedAt>=VOICE_CALL_CONNECT_MS)return end('failed');
  if(event.kind==='tick')return call;
  if(event.kind==='end')return end(event.reason);
  if(event.kind==='accept'){
    if(event.deviceId!==call.invitation.deviceId)throw new BeeperError('CALL_WRONG_DEVICE');
    if(call.state!=='ringing'||event.expectedRevision!==call.revision)throw new BeeperError('CALL_STALE');
    return {...call,state:'accepted',revision:call.revision+1,acceptedAt:now};
  }
  if(event.kind==='prepare'){
    if(call.state!=='accepted')throw new BeeperError('CALL_STALE');
    return {...call,state:'preparing',revision:call.revision+1};
  }
  if(event.kind==='connect'){
    beeperId(event.voiceSessionId);
    if(call.state!=='preparing')throw new BeeperError('CALL_STALE');
    return {...call,state:'connecting',revision:call.revision+1,voiceSessionId:event.voiceSessionId};
  }
  if(event.kind==='audio-active'){
    if(call.state!=='connecting'||call.voiceSessionId!==event.voiceSessionId)throw new BeeperError('CALL_STALE');
    return {...call,state:'active',revision:call.revision+1};
  }
  throw new BeeperError('CALL_INVALID');
}
