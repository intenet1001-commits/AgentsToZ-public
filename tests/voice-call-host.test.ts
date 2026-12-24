import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {BeeperStore} from '../src/beeperStore';import {BeeperHost,beeperDigest} from '../src/beeperHost';
import {VoiceCallHost,type VoiceCallAuthority} from '../src/voiceCallHost';import {VOICE_CALL_PROTOCOL} from '../src/voiceCallProtocol';
const cleanup:(()=>void)[]=[];afterEach(()=>cleanup.splice(0).reverse().forEach(fn=>fn()));
function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'voice-call-'));cleanup.push(()=>rmSync(dir,{recursive:true,force:true}));
 const store=new BeeperStore(dir);cleanup.push(()=>store.close());let now=1000,allowed=true,verified=true;
 const question=new BeeperHost(store,{snapshot:async()=>null,dispatch:async()=>{throw Error('must not input');}},()=>now).publish('occurrence_01',{targetId:'project_01',sessionId:'session_01',generation:'generation_01',inputRevision:0,questionHash:beeperDigest('question')});
 const invite={protocolVersion:VOICE_CALL_PROTOCOL,callId:'call_0001',hostId:'host_0001',deviceId:'device_01',createdAt:1000,expiresAt:31000,purpose:{kind:'answer-request',attentionRequestId:question.id,expectedRevision:1}};
 const authority:VoiceCallAuthority={hostId:'host_0001',deviceId:'device_01',validate:()=>{if(!allowed)throw Error('call grant revoked');}};
 const host=new VoiceCallHost(store,()=>{if(!verified)throw Error('unverified invitation');},()=>now);
 return {dir,store,question,invite,authority,host,revoke:()=>allowed=false,unverify:()=>verified=false,setNow:(n:number)=>now=n};
}
test('receive and accept keep the same pending question; media preparation is a separate durable transition',()=>{
 const f=fixture(),ring=f.host.receive(f.invite,f.authority),accept=f.host.transition(ring.invitation.callId,1,{kind:'accept',deviceId:'device_01',expectedRevision:1},f.authority);
 expect(accept.state).toBe('accepted');expect(accept.voiceSessionId).toBeNull();expect(f.store.get(f.question.id)?.state).toBe('pending');
 expect(f.host.transition(ring.invitation.callId,2,{kind:'prepare'},f.authority).state).toBe('preparing');
 expect(()=>f.host.transition(ring.invitation.callId,2,{kind:'prepare'},f.authority)).toThrow('CALL_STALE');
});
test('a second device/call never steals the live audio owner slot',()=>{
 const f=fixture();f.host.receive(f.invite,f.authority);
 expect(()=>f.host.receive({...f.invite,callId:'call_0002',deviceId:'device_02'},{...f.authority,deviceId:'device_02'})).toThrow('CALL_BUSY');
 expect(()=>f.host.transition('call_0001',1,{kind:'accept',deviceId:'device_02',expectedRevision:1},{...f.authority,deviceId:'device_02'})).toThrow('CALL_WRONG_DEVICE');
});
test('callId replay is immutable and cannot change question/purpose/device',()=>{
 const f=fixture();f.host.receive(f.invite,f.authority);expect(f.host.receive(f.invite,f.authority).revision).toBe(1);
 expect(()=>f.host.receive({...f.invite,purpose:{kind:'ops-work'}},f.authority)).toThrow('CALL_ID_CONFLICT');
});
test('call receive requires verified invitation and its own grant, then rechecks grant at accept',()=>{
 const f=fixture();f.unverify();expect(()=>f.host.receive(f.invite,f.authority)).toThrow('unverified invitation');
 const g=fixture();g.host.receive(g.invite,g.authority);g.revoke();expect(()=>g.host.transition('call_0001',1,{kind:'accept',deviceId:'device_01',expectedRevision:1},g.authority)).toThrow('call grant revoked');
});
test('local answer wins before remote accept; call decline does not cancel the task/question',()=>{
 const f=fixture();f.host.receive(f.invite,f.authority);f.store.transition(f.question.id,'pending','resolved');
 expect(()=>f.host.transition('call_0001',1,{kind:'accept',deviceId:'device_01',expectedRevision:1},f.authority)).toThrow('CALL_QUESTION_STALE');
 expect(f.host.transition('call_0001',1,{kind:'end',reason:'declined'},f.authority).ended).toBe('declined');expect(f.store.get(f.question.id)?.state).toBe('resolved');
});
test('host crash after media reservation ends interrupted and preserves original question and call receipt',()=>{
 const f=fixture();f.host.receive(f.invite,f.authority);f.host.transition('call_0001',1,{kind:'accept',deviceId:'device_01',expectedRevision:1},f.authority);f.host.transition('call_0001',2,{kind:'prepare'},f.authority);
 const second=new BeeperStore(f.dir);cleanup.push(()=>second.close());expect(second.call('call_0001')?.state).toBe('preparing');expect(second.recoverCalls(2000)).toBe(1);
 expect(second.call('call_0001')?.ended).toBe('interrupted');expect(second.get(f.question.id)?.state).toBe('pending');
 expect(f.host.transition('call_0001',4,{kind:'connect',voiceSessionId:'voice_0001'},f.authority).state).toBe('ended');
});
test('second store cannot reserve another call between receive checks',()=>{
 const f=fixture();f.host.receive(f.invite,f.authority);const second=new BeeperStore(f.dir);cleanup.push(()=>second.close());
 const host=new VoiceCallHost(second,()=>{},()=>1000);expect(()=>host.receive({...f.invite,callId:'call_0002'},f.authority)).toThrow('CALL_BUSY');
});
function activate(f:ReturnType<typeof fixture>){
 f.host.receive(f.invite,f.authority);f.host.transition('call_0001',1,{kind:'accept',deviceId:'device_01',expectedRevision:1},f.authority);f.host.transition('call_0001',2,{kind:'prepare'},f.authority);f.host.transition('call_0001',3,{kind:'connect',voiceSessionId:'voice_0001'},f.authority);f.host.transition('call_0001',4,{kind:'audio-active',voiceSessionId:'voice_0001'},f.authority);
}
test('internal media requires the exact active voice session and never approves the question',()=>{
 const f=fixture();f.host.receive(f.invite,f.authority);expect(()=>f.host.mediaGuard('call_0001','voice_0001',f.authority)).toThrow('CALL_MEDIA_INACTIVE');
 activate(f);expect(()=>f.host.mediaGuard('call_0001','voice_0002',f.authority)).toThrow('CALL_MEDIA_INACTIVE');
 const guard=f.host.mediaGuard('call_0001','voice_0001',f.authority);guard();guard();
 expect(f.store.get(f.question.id)?.state).toBe('pending');expect(f.store.call('call_0001')?.revision).toBe(5);f.revoke();expect(guard).toThrow('call grant revoked');
});
test('a saved media guard refuses a remotely answered question, ended call, or elapsed call limit',()=>{
 for(const reason of ['answered','ended','expired']){
  const f=fixture();activate(f);const guard=f.host.mediaGuard('call_0001','voice_0001',f.authority);
  if(reason==='answered')f.store.transition(f.question.id,'pending','resolved');
  if(reason==='ended')f.host.transition('call_0001',5,{kind:'end',reason:'interrupted'},f.authority);
  if(reason==='expired')f.setNow(901000);
  expect(guard).toThrow(reason==='answered'?'CALL_QUESTION_STALE':'CALL_MEDIA_INACTIVE');
 }
});
