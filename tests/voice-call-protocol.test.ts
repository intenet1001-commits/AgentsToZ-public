import {expect,test} from 'bun:test';
import {VOICE_CALL_PROTOCOL,VOICE_CALL_MAX_MS,initialVoiceCall,normalizeVoiceCallInvitation,reduceVoiceCall} from '../src/voiceCallProtocol';
const invite={protocolVersion:VOICE_CALL_PROTOCOL,callId:'call_0001',hostId:'host_0001',deviceId:'device_01',createdAt:1000,expiresAt:31000,purpose:{kind:'answer-request',attentionRequestId:'question_01',expectedRevision:1}} as const;
test('ring/accept does not produce a voice session or an answer',()=>{
  const ring=initialVoiceCall(invite),accepted=reduceVoiceCall(ring,{kind:'accept',deviceId:'device_01',expectedRevision:1},2000);
  expect(ring.voiceSessionId).toBeNull();expect(accepted.state).toBe('accepted');expect(accepted.voiceSessionId).toBeNull();expect(accepted.invitation.purpose).toEqual(invite.purpose);
});
test('active requires accepted call and exact connected media session',()=>{
  const ring=initialVoiceCall(invite);expect(()=>reduceVoiceCall(ring,{kind:'connect',voiceSessionId:'voice_0001'},2000)).toThrow('CALL_STALE');
  const accepted=reduceVoiceCall(ring,{kind:'accept',deviceId:'device_01',expectedRevision:1},2000),preparing=reduceVoiceCall(accepted,{kind:'prepare'},2050),connecting=reduceVoiceCall(preparing,{kind:'connect',voiceSessionId:'voice_0001'},2100);
  expect(()=>reduceVoiceCall(connecting,{kind:'audio-active',voiceSessionId:'voice_0002'},2200)).toThrow('CALL_STALE');
  expect(reduceVoiceCall(connecting,{kind:'audio-active',voiceSessionId:'voice_0001'},2200).state).toBe('active');
});
test('late/wrong device accept and duplicate revision do not start another call',()=>{
  const ring=initialVoiceCall(invite);expect(()=>reduceVoiceCall(ring,{kind:'accept',deviceId:'device_02',expectedRevision:1},2000)).toThrow('CALL_WRONG_DEVICE');
  expect(()=>reduceVoiceCall(ring,{kind:'accept',deviceId:'device_01',expectedRevision:2},2000)).toThrow('CALL_STALE');
  expect(reduceVoiceCall(ring,{kind:'accept',deviceId:'device_01',expectedRevision:1},31000).ended).toBe('expired');
});
test('cancelled or timed out calls cannot revive, and question identity survives fallback',()=>{
  const ring=initialVoiceCall(invite),end=reduceVoiceCall(ring,{kind:'end',reason:'cancelled'},2000);
  expect(reduceVoiceCall(end,{kind:'accept',deviceId:'device_01',expectedRevision:1},2100)).toBe(end);expect(end.invitation.purpose).toEqual(invite.purpose);
  const accepted=reduceVoiceCall(ring,{kind:'accept',deviceId:'device_01',expectedRevision:1},2000);expect(reduceVoiceCall(accepted,{kind:'tick'},2000+VOICE_CALL_MAX_MS).ended).toBe('limit');
});
test('call invitation is bounded and cannot carry credentials or commands',()=>{
  for(const value of [{...invite,providerKey:'secret'},{...invite,expiresAt:31001},{...invite,purpose:{...invite.purpose,answer:'yes'}},{...invite,deviceId:'other'},{...invite,protocolVersion:'v2'}])expect(()=>normalizeVoiceCallInvitation(value)).toThrow();
  expect(JSON.stringify(normalizeVoiceCallInvitation(invite))).toBe(JSON.stringify(invite));
});
test('late media activation cannot turn a failed connection into an active call',()=>{
 const accepted=reduceVoiceCall(initialVoiceCall(invite),{kind:'accept',deviceId:'device_01',expectedRevision:1},2000);
 const preparing=reduceVoiceCall(accepted,{kind:'prepare'},2100),connecting=reduceVoiceCall(preparing,{kind:'connect',voiceSessionId:'voice_0001'},2200);
 expect(reduceVoiceCall(connecting,{kind:'audio-active',voiceSessionId:'voice_0001'},47000).ended).toBe('failed');
});
