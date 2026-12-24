import {describe,test,expect} from 'bun:test';
import {Database} from 'bun:sqlite';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes,randomUUID,generateKeyPairSync,sign} from 'node:crypto';
import {CommunityRegistry} from '../cloud/screen-community/src/registry';
import {CommunityAccessRegistry,type PhoneInviteAttestationVerifier} from '../cloud/screen-community/src/accessRegistry';
import {DurableRegistryStore} from '../cloud/screen-community/src/store';
import {ENROLLMENT_REQUESTS_PER_COMMUNITY,ENROLLMENT_REQUESTS_PER_KEY,LEGACY_ENTRY_REQUESTS_PER_COMMUNITY,spendEnrollmentBudget} from '../cloud/screen-community/src/enrollmentGate';
import {REQUEST_DOMAIN,hash,keyString,verifyEnvelope,type Operation,type Member} from '../cloud/screen-community/src/protocol';
import {ACCESS_REQUEST_DOMAIN,verifyAccessEnvelope,type AccessPlan,type AccessOperation,type AccessEnvelope} from '../cloud/screen-community/src/accessProtocol';
import {PHONE_INVITE_PROOF,phoneInviteAttestationHash,phoneInviteBinding} from '../cloud/screen-community/src/phoneInvite';
import {safetyPolicyDigest} from '../cloud/screen-community/src/screenSafety';
import type {AccessAuthorization} from '../cloud/screen-community/src/accessProtocol';

// Strangers who know the public community coordinates must not be able to use up the owner's own enrollment (2026-11-10).
// The workerd flood/notification journey is cloud/screen-community/tests/enrollment-gate-worker.mjs; this pins the edges with a clock.
const key=()=>generateKeyPairSync('ec',{namedCurve:'prime256v1'});
type Keys=ReturnType<typeof key>;
interface Device {host:Keys;bio:Keys;operation:Keys;device:string}
const device=():Device=>({host:key(),bio:key(),operation:key(),device:randomUUID()});

function fixture(phoneAttestation?:PhoneInviteAttestationVerifier){
  let now=1_800_000_000_000;
  const db=new Database(':memory:'),store=new DurableRegistryStore({sql:{exec:(sql:string,...args:unknown[])=>db.query(sql).all(...args as never[]) as never},
    transactionSync:<T>(body:()=>T)=>db.transaction(body)()});
  const issuer=key(),issuerPublic=keyString(issuer.publicKey),state=randomBytes(32),profile=randomUUID(),admin=device();
  const signature=(bytes:Buffer,signer:Keys['privateKey'],domain:Buffer)=>sign('sha256',Buffer.concat([domain,bytes]),{key:signer,dsaEncoding:'ieee-p1363'}).toString('base64url');
  const legacy=()=>new CommunityRegistry(store,issuer.privateKey,state,()=>now,()=>true);
  const v1=(op:Operation,args:unknown[],signer:Keys['privateKey'],actor:string|null=null)=>{
    const bytes=Buffer.from(JSON.stringify([1,op,randomUUID(),now,randomBytes(32).toString('base64url'),actor,args]));
    return verifyEnvelope(legacy().handle({payload:bytes.toString('base64url'),signature:signature(bytes,signer,REQUEST_DOMAIN),
      ...(op==='bootstrap'?{hostSignature:signature(bytes,admin.host.privateKey,REQUEST_DOMAIN)}:{})},'software').envelope,issuerPublic);
  };
  const booted=v1('bootstrap',[profile,admin.device,'3호',keyString(admin.host.publicKey),keyString(admin.bio.publicKey),'control','Fixture','mac'],admin.bio.privateKey);
  const cid=booted[4] as string,adminId=booted[6] as string;
  const service=()=>new CommunityAccessRegistry(store,issuer.privateKey,issuerPublic,state,()=>now,['com.example.phone'],true,null,phoneAttestation);
  const request=(op:AccessOperation,args:unknown[],signer:Keys['privateKey'],actor:string|null=null):AccessEnvelope=>{
    const bytes=Buffer.from(JSON.stringify([2,op,randomUUID(),now,randomBytes(32).toString('base64url'),actor,args]));return {payload:bytes.toString('base64url'),signature:signature(bytes,signer,ACCESS_REQUEST_DOMAIN)};
  };
  const run=(envelope:AccessEnvelope)=>{const response=service().handle(envelope,'software');const fields=verifyAccessEnvelope(response.envelope,issuerPublic);return {status:response.status,kind:fields[1] as string,value:fields[4] as any};};
  const plan=(d:Device,overrides:Partial<AccessPlan>={}):AccessPlan=>({version:1,profileId:profile,deviceId:d.device,name:'iPad',kind:'mobile',hostKey:keyString(d.host.publicKey),
    biometricKey:keyString(d.bio.publicKey),operationKey:keyString(d.operation.publicKey),controlKey:null,agentDeviceId:null,capabilities:['screen.view'],...overrides});
  const prepare=(d:Device,...rest:unknown[])=>run(request('prepare',[plan(d),...rest],d.host.privateKey));
  const mode=(value?:'open'|'invite-only')=>run(request('enrollment-mode',value?[cid,value]:[cid],value?admin.bio.privateKey:admin.host.privateKey,adminId));
  const invite=()=>run(request('enrollment-invite',[cid],admin.host.privateKey,adminId)).value.invite as string;
  const entry=(d:Device)=>v1('entry',[profile,d.device,'iPad',keyString(d.host.publicKey),keyString(d.bio.publicKey),'none',cid,'ios'],d.host.privateKey);
  return {store,profile,cid,admin,adminId,v1,entry,request,run,plan,prepare,mode,invite,signature,
    verify:(envelope:AccessEnvelope)=>verifyAccessEnvelope(envelope,issuerPublic),now:()=>now,advance:(ms:number)=>{now+=ms;}};
}

describe('short-lived biometric phone invites',()=>{
  const token=()=>randomBytes(32).toString('base64url');
  const arm=(f:ReturnType<typeof fixture>,invite:string,caps:AccessPlan['capabilities']=['screen.view'],first=false,ms=120_000,
    signer=f.admin.bio.privateKey)=>f.run(f.request('invite-approve',[f.cid,hash(invite),caps,first,f.now()+ms],signer,f.adminId));
  const installAdminPolicy=(f:ReturnType<typeof fixture>)=>{
    const plan=f.plan(f.admin,{kind:'desktop'});
    f.store.put(`access-policy:${f.adminId}`,{plan,enrollmentId:f.adminId,revision:1});
    return plan;
  };
  function redeem(f:ReturnType<typeof fixture>,invite:string,target:Device,admin=false,overrides:Partial<AccessPlan>={}){
    const plan=f.plan(target,overrides),session=key(),sessionPublicKey=keyString(session.publicKey);
    const binding=phoneInviteBinding(f.cid,hash(invite),admin,plan,sessionPublicKey);
    const proof=f.signature(binding,target.bio.privateKey,PHONE_INVITE_PROOF);
    const attestation={keyId:'fixture-app-key',object:phoneInviteAttestationHash(binding,Buffer.from(proof,'base64url')).toString('base64url')};
    const body={kind:'preapproved-phone-v1',invite,administrator:admin,attestation,phoneProof:proof,sessionPublicKey};
    return {request:f.request('prepare',[plan,body],target.host.privateKey),plan,body,session};
  }
  const attestation:PhoneInviteAttestationVerifier=(id,object,binding)=>{
    // Forged attestations cannot be minted in tests. The independently replayed Apple vector exercises the real validator.
    if(id!=='fixture-app-key'||typeof object!=='string'||object!==binding.toString('base64url'))throw Error('bad fixture proof');
  };
  test('negotiates readiness for the current management Mac without issuing or journaling an invite',()=>{
    const f=fixture(attestation),request=f.request('phone-invite-status',[f.cid],f.admin.host.privateKey,f.adminId);
    const [,,id]=JSON.parse(Buffer.from(request.payload,'base64url').toString());
    expect(f.run(request)).toEqual({status:200,kind:'phone-invite-ready',value:{version:1,profileId:f.profile,
      communityId:f.cid,enrollmentId:f.adminId,keyEpoch:1}});
    expect(f.store.get(`access-receipt:${id}`)).toBeUndefined();
    expect(f.store.get(`access-phone-invites:${f.cid}`)).toBeUndefined();
    expect(f.run(f.request('phone-invite-status',[f.cid],f.admin.bio.privateKey,f.adminId)).value).toEqual({code:'INVALID_PROOF'});
    const member=f.store.get<Member>(`member:${f.adminId}`)!;
    f.store.put(`member:${f.adminId}`,{...member,admin:false});
    expect(f.run(request).value).toEqual({code:'PHONE_INVITE_APPROVER_REQUIRED'});
    const unavailable=fixture();
    expect(unavailable.run(unavailable.request('phone-invite-status',[unavailable.cid],unavailable.admin.host.privateKey,unavailable.adminId)).value).toEqual({code:'PHONE_INVITE_UNAVAILABLE'});
  });
  test('binds plan and new session keys and returns the same receipt only while both devices are current',()=>{
    const f=fixture(attestation),invite=token(),phone=device();
    installAdminPolicy(f);
    expect(arm(f,invite,['screen.view'],false,120_000,f.admin.host.privateKey).value).toEqual({code:'INVALID_PROOF'});
    expect(arm(f,invite,['screen.view'],false,120_001).value).toEqual({code:'PHONE_INVITE_INVALID'});
    expect(arm(f,invite,['screen.view','computer-use.browser']).value).toEqual({code:'PHONE_INVITE_CAPABILITY_DENIED'});
    expect(arm(f,invite,['screen.view'],true)).toMatchObject({kind:'phone-invite-approved',value:{communityId:f.cid,profileId:f.profile,inviteHash:hash(invite),firstPhoneAdmin:true}});
    const expanded=redeem(f,invite,phone,true,{capabilities:['screen.view','screen.control']});
    expect(f.run(expanded.request).value).toEqual({code:'PHONE_INVITE_CAPABILITY_DENIED'});
    const attempt=redeem(f,invite,phone,true);
    const tamper=f.request('prepare',[attempt.plan,{...attempt.body,sessionPublicKey:keyString(key().publicKey)}],phone.host.privateKey);
    expect(f.run(tamper).value).toEqual({code:'PHONE_INVITE_PROOF_INVALID'});
    const created=f.run(attempt.request);expect(created.kind).toBe('phone-invite-redeemed');
    const grant=f.verify(created.value.authorization),session=f.verify(created.value.session),id=JSON.parse(Buffer.from(attempt.request.payload,'base64url').toString())[2];
    expect(grant.slice(1,3)).toEqual(['authorization',id]);expect(session.slice(1,3)).toEqual(['session',id]);
    expect(grant[4]).toMatchObject({communityId:f.cid,deviceId:phone.device,capabilities:['screen.view']});
    expect(session[4]).toMatchObject({communityId:f.cid,sessionId:id,publicKey:keyString(attempt.session.publicKey),sequence:0});
    const authorization=grant[4] as AccessAuthorization,enrollment=authorization.enrollmentId;
    const sessionStatus=()=>f.run(f.request('session-status',[f.cid,id],attempt.session.privateKey,enrollment));
    expect(sessionStatus().value).toEqual({code:'PHONE_INVITE_NOTIFICATIONS_REQUIRED'});
    const subscription=(value:unknown,sequence:number)=>f.run(f.request('screen-safety-subscribe',[f.cid,value,
      {sequence,keyEpoch:authorization.keyEpoch,policyDigest:safetyPolicyDigest(authorization)}],phone.operation.privateKey,enrollment));
    expect(subscription({token:'ae'.repeat(32),environment:'sandbox',topic:'com.example.phone'},1).kind).toBe('safety-subscribed');
    expect(sessionStatus().kind).toBe('session');
    expect(subscription(null,2).kind).toBe('safety-subscribed');
    expect(sessionStatus().value).toEqual({code:'PHONE_INVITE_NOTIFICATIONS_REQUIRED'});
    expect(f.run(attempt.request)).toEqual(created);
    expect(f.run(redeem(f,invite,device()).request).value).toEqual({code:'PHONE_INVITE_INVALID'});
    expect(arm(f,token(),['screen.view'],true).value).toEqual({code:'PHONE_INVITE_MANAGEMENT_DENIED'});
    const notices=f.run(f.request('join-notices',[f.cid],f.admin.operation.privateKey,f.adminId));
    expect(notices.kind).toBe('join-notices');
    expect(notices.value.notices).toMatchObject([{joinId:id,revocable:true}]);
    const recovered=f.run(f.request('receipt',[id],phone.host.privateKey));expect(recovered.kind).toBe('receipt');
    expect(f.verify(recovered.value.result)[4]).toEqual(created.value);
    expect(f.run(f.request('join-revoke',[f.cid,enrollment],f.admin.bio.privateKey,f.adminId)).kind).toBe('join-revoked');
    expect(f.run(attempt.request).value).toEqual({code:'NOT_ENROLLED'});
    expect(f.run(f.request('receipt',[id],phone.host.privateKey)).value).toEqual({code:'NOT_ENROLLED'});
    expect(f.run(f.request('recover-registration',[attempt.plan,attempt.request],phone.host.privateKey)).value).toEqual({code:'NOT_ENROLLED'});
    const fresh=token();arm(f,fresh);
    expect(f.run(redeem(f,fresh,phone).request).value).toEqual({code:'REVOKED_IDENTITY'});
  });
  test('rejects expiry, wrong community, owner-presence claims, and approval context changes before redemption',()=>{
    const f=fixture(attestation),invite=token(),phone=device();
    expect(arm(f,invite).kind).toBe('phone-invite-approved');
    const foreign=redeem(f,invite,phone,false,{profileId:randomUUID()});
    expect(f.run(foreign.request).value).toEqual({code:'OTHER_COMMUNITY'});
    f.advance(120_000);
    expect(f.run(redeem(f,invite,phone).request).value).toEqual({code:'PHONE_INVITE_INVALID'});
    const later=token();expect(arm(f,later).kind).toBe('phone-invite-approved');
    const adminKey=f.store.get<Member>(`member:${f.adminId}`)!;
    f.store.put(`member:${f.adminId}`,{...adminKey,revokedAt:f.now()});
    expect(f.run(redeem(f,later,phone).request).value).toEqual({code:'NOT_ENROLLED'});
    f.store.put(`member:${f.adminId}`,adminKey);
    f.store.put(`access-policy:${f.adminId}`,{plan:f.plan(f.admin,{version:2,authenticationPolicy:'macos-owner-presence-v1',kind:'desktop'}),enrollmentId:f.adminId,revision:1});
    expect(arm(f,token()).value).toEqual({code:'BIOMETRIC_POLICY_REQUIRED'});
  });
});

describe('community enrollment cannot be used up by strangers, and the owner can make it invite-only',()=>{
  // 2026-11-10 review: re-sending a queued plan used to spend the community's ceiling too, so twenty keys re-sending six times a
  // minute each (120) kept every new request RATE_LIMITED. A re-send now spends only its own key's six.
  test('each key has its own six a minute, and keys re-sending their queued plans leave the community ceiling to everyone else',()=>{
    const f=fixture(),keys=Array.from({length:ENROLLMENT_REQUESTS_PER_COMMUNITY/ENROLLMENT_REQUESTS_PER_KEY+4},device);
    for(const d of keys){
      const first=f.prepare(d);expect(first.kind).toBe('prepared');
      for(let n=1;n<ENROLLMENT_REQUESTS_PER_KEY;n++)expect(f.prepare(d).value.planId).toBe(first.value.planId);
      expect(f.prepare(d).value).toEqual({code:'RATE_LIMITED'});
    }
    const owner=device();expect(f.prepare(owner).kind).toBe('prepared');
    f.advance(60_000);expect(f.prepare(keys[0]!).kind).toBe('prepared');
  });
  test('the community ceiling counts only new requests and resets each minute',()=>{
    const f=fixture(),spend=(requester:string,fresh:boolean)=>spendEnrollmentBudget(f.store,'access-prepare',f.cid,requester,f.now(),{fresh});
    const requesters=Array.from({length:ENROLLMENT_REQUESTS_PER_COMMUNITY+1},()=>keyString(key().publicKey));
    for(const requester of requesters.slice(0,ENROLLMENT_REQUESTS_PER_COMMUNITY))spend(requester,true);
    expect(()=>spend(requesters.at(-1)!,true)).toThrow('RATE_LIMITED');
    // A re-sent request adds nothing to the queue or the admins' alerts: only its own key's turn applies.
    expect(()=>spend(requesters.at(-1)!,false)).not.toThrow();
    for(let n=1;n<ENROLLMENT_REQUESTS_PER_KEY;n++)spend(requesters[0]!,false);
    expect(()=>spend(requesters[0]!,false)).toThrow('RATE_LIMITED');
    f.advance(60_000);expect(()=>spend(requesters.at(-1)!,true)).not.toThrow();
  });
  test('the v1 public entry keeps its old six new requests a minute for the whole community, so a key flood cannot multiply admin alerts',()=>{
    const f=fixture(),flood=Array.from({length:10},device),queued=()=>(f.store.get<string[]>('notification-queue')??[]).length;
    const results=flood.map(d=>f.entry(d));
    expect(results.filter(r=>r[1]==='pending')).toHaveLength(LEGACY_ENTRY_REQUESTS_PER_COMMUNITY);
    for(const r of results.slice(LEGACY_ENTRY_REQUESTS_PER_COMMUNITY))expect(r.at(-1)).toBe('RATE_LIMITED');
    expect(queued()).toBe(LEGACY_ENTRY_REQUESTS_PER_COMMUNITY);
    // A re-sent entry answers with the same pending request and announces nothing more.
    const again=f.entry(flood[0]!);expect(again[1]).toBe('pending');expect(again[4]).toBe(results[0]![4]);expect(queued()).toBe(LEGACY_ENTRY_REQUESTS_PER_COMMUNITY);
    f.advance(60_000);expect(f.entry(device())[1]).toBe('pending');expect(queued()).toBe(LEGACY_ENTRY_REQUESTS_PER_COMMUNITY+1);
  });
  test('default open mode admits an uninvited request, and setting a mode again keeps its revision',()=>{
    const f=fixture();
    expect(f.mode().value).toMatchObject({enrollment:'open',revision:0});expect(f.prepare(device()).kind).toBe('prepared');
    expect(f.mode('invite-only').value).toMatchObject({enrollment:'invite-only',revision:1});
    expect(f.mode('invite-only').value).toMatchObject({enrollment:'invite-only',revision:1});
    expect(f.mode().value).toMatchObject({enrollment:'invite-only',revision:1});
  });
  test('an invitation is held by the first plan that uses it and ends after its ten minutes',()=>{
    const f=fixture();f.mode('invite-only');const guest=device(),token=f.invite();
    const first=f.prepare(guest,token);expect(first.kind).toBe('prepared');
    expect(f.prepare(guest,token).value.planId).toBe(first.value.planId);
    expect(f.run(f.request('prepare',[f.plan(guest,{name:'Changed'}),token],guest.host.privateKey)).value).toEqual({code:'ENROLLMENT_INVITE_INVALID'});
    expect(f.prepare(device(),'not-an-invite').value).toEqual({code:'ENROLLMENT_INVITE_INVALID'});
    const later=f.invite();f.advance(10*60_000);expect(f.prepare(device(),later).value).toEqual({code:'ENROLLMENT_INVITE_INVALID'});
    expect(f.prepare(device()).value).toEqual({code:'ENROLLMENT_INVITE_REQUIRED'});
  });
  test('an invited request whose answer was lost is recovered from its original signed envelope, never replayed',()=>{
    const f=fixture();f.mode('invite-only');const guest=device(),original=f.request('prepare',[f.plan(guest),f.invite()],guest.host.privateKey);
    const committed=f.run(original);expect(committed.kind).toBe('prepared');
    const found=f.run(f.request('recover-registration',[f.plan(guest),original],guest.host.privateKey));
    expect(found.kind).toBe('prepared');expect(found.value.planId).toBe(committed.value.planId);
    const lost=device(),never=f.request('prepare',[f.plan(lost),f.invite()],lost.host.privateKey);f.advance(60_001);
    expect(f.run(f.request('recover-registration',[f.plan(lost),never],lost.host.privateKey)).kind).toBe('registration-absent');
  });
  test('invite-only closes the v1 public entry, keeps a v1 join with an admin code, and needs the admin biometric key of a biometric admin',()=>{
    const f=fixture();f.mode('invite-only');const phone=device(),other=device();
    const entry=f.v1('entry',[f.profile,phone.device,'iPad',keyString(phone.host.publicKey),keyString(phone.bio.publicKey),'none',f.cid,'ios'],phone.host.privateKey);
    expect(entry.at(-1)).toBe('ENROLLMENT_INVITE_REQUIRED');
    const code=f.v1('invite',[f.cid],f.admin.host.privateKey,f.adminId)[8];
    expect(f.v1('join',[f.profile,other.device,'Mac',keyString(other.host.publicKey),keyString(other.bio.publicKey),'view',code],other.host.privateKey)[1]).toBe('pending');
    // An owner-presence (V2) admin approves nothing, and so changes no enrollment mode either.
    f.store.put(`access-policy:${f.adminId}`,{plan:f.plan(f.admin,{version:2,authenticationPolicy:'macos-owner-presence-v1',kind:'desktop'}),enrollmentId:f.adminId,revision:1});
    expect(f.mode('open').value).toEqual({code:'BIOMETRIC_POLICY_REQUIRED'});
  });
  test('the Mac Viewer and the phone show both refusal codes as one shared Korean and English message',()=>{
    const read=(path:string)=>readFileSync(join(import.meta.dir,'..',path),'utf8');
    const core=read('native/screen-control/Sources/ScreenControlCore/CommunityPendingRegistrationPresentation.swift').split('public enum CommunityEnrollmentInvitePresentation')[1]!;
    for(const code of ['ENROLLMENT_INVITE_REQUIRED','ENROLLMENT_INVITE_INVALID']){
      expect(read('cloud/screen-community/src/accessRegistry.ts')).toContain(`'${code}'`);expect(core).toContain(`case "${code}":`);
    }
    for(const message of core.match(/Message = "([^"]+)"/g)!){expect(message).toMatch(/[가-힣]/);expect(message).toMatch(/\([A-Z][^)]*\.\)"$/);expect(message).not.toContain('승인을 기다리');}
    for(const path of ['native/screen-control/Sources/AgentsToZViewer/ViewerCommunityAccount.swift','mobile/ios/App/ScreenCommunityDevices.swift'])
      expect(read(path)).toContain('case "ENROLLMENT_INVITE_REQUIRED", "ENROLLMENT_INVITE_INVALID": return CommunityEnrollmentInvitePresentation.message(for: code) ?? code');
  });
});
