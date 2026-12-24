import {test,expect} from 'bun:test';
import {Database} from 'bun:sqlite';
import {createHash,generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {resolve} from 'node:path';
import {CommunityAccessRegistry} from '../cloud/screen-community/src/accessRegistry';
import {CommunityRegistry} from '../cloud/screen-community/src/registry';
import {DurableRegistryStore} from '../cloud/screen-community/src/store';
import {REQUEST_DOMAIN,keyString,verifyEnvelope} from '../cloud/screen-community/src/protocol';
import {ACCESS_REQUEST_DOMAIN,CAPABILITIES,MACOS_OWNER_PRESENCE_POLICY,accessPlan,accessPlanBytes,accessSigned,verifyAccessEnvelope,type AccessOperation,type AccessPlan} from '../cloud/screen-community/src/accessProtocol';
import {safetyPolicyDigest} from '../cloud/screen-community/src/screenSafety';
import {CommunityAccessReply} from '../src/communityAccessClient';
import {CommunityComponentAuthorization} from '../src/communityComponentIdentity';
import {communitySafetyPolicyDigest,CommunitySafetyRound} from '../src/communityScreenSafetyClient';
import oldGolden from '../native/screen-control/Tests/Fixtures/community-access-v2.json';
import golden from '../native/screen-control/Tests/Fixtures/community-macos-owner-presence-v2.json';

// Software keys, in-memory SQLite and fixed issuer only. This does not exercise OS authentication.
const pair=()=>generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const person=(name:string)=>({name,device:randomUUID(),host:pair(),owner:pair(),operation:pair(),control:pair(),agent:randomUUID(),enrollment:null as string|null});
type Person=ReturnType<typeof person>;
function fixture(){
 const now=1_800_000_000_000,db=new Database(':memory:'),issuer=pair(),issuerPublic=keyString(issuer.publicKey),root=person('Mac3 BIO fixture'),profile=randomUUID(),stateKey=randomBytes(32);
 const store=new DurableRegistryStore({sql:{exec:(sql:string,...args:unknown[])=>db.query(sql).all(...args as never[]) as never},transactionSync:<T>(fn:()=>T)=>db.transaction(fn)()});
 const signature=(bytes:Buffer,p:Person,role:'host'|'owner'|'operation'|'control',domain:Buffer)=>sign('sha256',Buffer.concat([domain,bytes]),{key:p[role].privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
 const legacy=new CommunityRegistry(store,issuer.privateKey,stateKey,()=>now,()=>true),boot=Buffer.from(JSON.stringify([1,'bootstrap',randomUUID(),now,randomBytes(32).toString('base64url'),null,[profile,root.device,root.name,keyString(root.host.publicKey),keyString(root.owner.publicKey),'none','Fixture']]));
 const bootFields=verifyEnvelope(legacy.handle({payload:boot.toString('base64url'),signature:signature(boot,root,'owner',REQUEST_DOMAIN),hostSignature:signature(boot,root,'host',REQUEST_DOMAIN)},'fixture').envelope,issuerPublic);
 expect(bootFields[1]).toBe('member');const cid=bootFields[4] as string;root.enrollment=bootFields[6] as string;
 const service=()=>new CommunityAccessRegistry(store,issuer.privateKey,issuerPublic,stateKey,()=>now);
 function call(op:AccessOperation,args:unknown[],p=root,role:'host'|'owner'|'operation'|'control'='host',actor=p.enrollment){
  const id=randomUUID(),bytes=Buffer.from(JSON.stringify([2,op,id,now,randomBytes(32).toString('base64url'),actor,args]));
  const response=service().handle({payload:bytes.toString('base64url'),signature:signature(bytes,p,role,ACCESS_REQUEST_DOMAIN)},'fixture'),fields=verifyAccessEnvelope(response.envelope,issuerPublic);
  return {id,envelope:response.envelope,kind:fields[1] as string,value:fields[4] as any};
 }
 function plan(p:Person,version:1|2=2):AccessPlan{return {version,...(version===2?{authenticationPolicy:MACOS_OWNER_PRESENCE_POLICY}:{}),profileId:profile,deviceId:p.device,name:p.name,kind:'desktop',hostKey:keyString(p.host.publicKey),biometricKey:keyString(p.owner.publicKey),operationKey:keyString(p.operation.publicKey),controlKey:keyString(p.control.publicKey),agentDeviceId:p.agent,capabilities:[...CAPABILITIES]};}
 function stage(p:Person,value=plan(p)){return call('prepare',[value],p,'host',null);}
 function approve(p:Person,value=plan(p)){
  const pending=stage(p,value);expect(pending.kind).toBe('prepared');const review=call('review',[cid,pending.value.planId]);expect(review.kind).toBe('review');
  expect(review.value.plan).toEqual(value);
  const auth=call('approve',[cid,pending.value.planId,review.value.digest,review.value.challenge,review.value.revision],root,'owner');expect(auth.kind).toBe('authorization');p.enrollment=auth.value.enrollmentId;
  return {...auth,planId:pending.value.planId,review};
 }
 approve(root,plan(root,1));
 return {now,db,store,root,profile,cid,issuer,issuerPublic,legacy,service,signature,call,plan,stage,approve};
}

test('V1 plan bytes stay fixed while the shared V2 policy is mandatory and included last',()=>{
 expect(createHash('sha256').update(accessPlanBytes(accessPlan(oldGolden.plan))).digest('hex')).toBe(oldGolden.digest);
 expect(createHash('sha256').update(accessPlanBytes(accessPlan(golden.plan))).digest('hex')).toBe(golden.planDigest);
 const values=JSON.parse(accessPlanBytes(accessPlan(golden.plan)).toString());expect(values.at(-1)).toBe(MACOS_OWNER_PRESENCE_POLICY);expect(values[0]).toBe(2);
 for(const value of [
  {...golden.plan,authenticationPolicy:undefined},
  {...golden.plan,authenticationPolicy:'biometric'},
  {...golden.plan,kind:'mobile'},
  {...golden.plan,version:1},
  {...golden.plan,version:3},
  {...golden.plan,extra:true},
 ])expect(()=>accessPlan(value)).toThrow();
 const {authenticationPolicy,...missing}=golden.plan;expect(()=>accessPlan(missing)).toThrow();
});

test('service and component SDK bind the same V2 digest without reclassifying it as BIO',async()=>{
 const requestId=JSON.parse(Buffer.from(golden.authorizationEnvelope.payload,'base64url').toString())[2] as string;
 const reply=await CommunityAccessReply.verify(golden.authorizationEnvelope,golden.authority.issuerPublicKey,requestId,golden.now);
 const auth=await CommunityComponentAuthorization.fromReply(reply,golden.authority.profileId,golden.authorization.deviceId,golden.now);
 expect(auth.body.version).toBe(2);expect(auth.body.authenticationPolicy).toBe(MACOS_OWNER_PRESENCE_POLICY);
 expect(auth.policyDigest).toBe(golden.authorizationPolicyDigest);
 expect(safetyPolicyDigest(golden.authorization as any)).toBe(golden.authorizationPolicyDigest);
 expect(communitySafetyPolicyDigest(golden.authorization as any)).toBe(golden.authorizationPolicyDigest);
 for(const change of [{version:1},{version:3},{authenticationPolicy:'unknown'},{deviceKind:'mobile'}]){
  expect(()=>safetyPolicyDigest({...golden.authorization,...change} as any)).toThrow();
  expect(()=>communitySafetyPolicyDigest({...golden.authorization,...change} as any)).toThrow();
 }
});

test('even an issuer-signed malformed owner policy is refused by the component SDK',async()=>{
 const f=fixture(),one=person('Mac1'),auth=f.approve(one).value;
 const missing={...auth};delete missing.authenticationPolicy;
 for(const value of [missing,{...auth,version:1},{...auth,version:3},{...auth,authenticationPolicy:'unknown'},{...auth,deviceKind:'mobile'}]){
  const id=randomUUID(),envelope=accessSigned('authorization',id,f.now,value,f.issuer.privateKey),reply=await CommunityAccessReply.verify(envelope,f.issuerPublic,id,f.now);
  await expect(CommunityComponentAuthorization.fromReply(reply,f.profile,one.device,f.now)).rejects.toThrow();
 }
});

test('V1 administrator approves a fresh V2 desktop and renewal/directory/screen tickets preserve its policy',()=>{
 const f=fixture(),one=person('Mac1 OS owner fixture'),approved=f.approve(one),body=approved.value;
 expect(body.version).toBe(2);expect(body.authenticationPolicy).toBe(MACOS_OWNER_PRESENCE_POLICY);expect(body.biometricPublicKey).toBe(f.plan(one).biometricKey);
 const current=f.call('authorization',[f.cid],one,'operation');expect(current.value).toEqual(body);
 const recovered=f.call('recover-registration',[f.plan(one)],one,'host',null);expect(recovered.kind).toBe('authorization');expect(recovered.value).toEqual(body);
 const directory=f.call('receiver-directory',[f.cid],f.root);expect(directory.value.find((b:any)=>b.deviceId===one.device)).toEqual(body);
 expect(f.call('receiver-ticket',[f.cid,randomUUID()],one).kind).toBe('ticket');
 expect(f.call('relay-ticket',[f.cid,'screen',randomUUID(),'client',null],one,'operation').kind).toBe('ticket');
 expect(f.call('component-ticket',[f.cid,'teams',randomUUID(),'client'],one,'control').kind).toBe('ticket');
});

test('existing V1 and V2 key policies cannot silently convert in either direction or change owner/operation keys',()=>{
 const f=fixture(),one=person('Mac1'),original=f.approve(one);
 expect(f.stage(f.root,f.plan(f.root,2)).value.code).toBe('AUTHENTICATION_POLICY_IMMUTABLE');
 expect(f.stage(one,f.plan(one,1)).value.code).toBe('AUTHENTICATION_POLICY_IMMUTABLE');
 expect(f.call('recover-registration',[f.plan(one,1)],one,'host',null).value.code).toBe('AUTHENTICATION_POLICY_IMMUTABLE');
 const changed={...f.plan(one),name:'Mac1 renamed',capabilities:f.plan(one).capabilities.filter(c=>c!=='screen.owner-delegation')};
 const next=f.approve(one,changed);expect(next.value.authenticationPolicy).toBe(MACOS_OWNER_PRESENCE_POLICY);expect(next.value.biometricPublicKey).toBe(original.value.biometricPublicKey);
 const altered={...changed,operationKey:keyString(pair().publicKey)},pending=f.stage(one,altered),review=f.call('review',[f.cid,pending.value.planId]);
 expect(f.call('approve',[f.cid,pending.value.planId,review.value.digest,review.value.challenge,review.value.revision],f.root,'owner').value.code).toBe('OWNER_KEYS_IMMUTABLE');
 expect(f.call('authorization',[f.cid],one,'operation').value).toEqual(next.value);
});

test('an unresolved V1 request cannot be replaced by a V2 request even with a different host key',()=>{
 const f=fixture(),one=person('Unregistered Mac1'),first=f.stage(one,f.plan(one,1));expect(first.kind).toBe('prepared');
 const other=person('Different key');other.device=one.device;
 expect(f.stage(other,f.plan(other,2)).value.code).toBe('RECOVER_EXISTING_REQUEST');
 expect(f.call('status',[first.value.planId],one,'host',null).value.planId).toBe(first.value.planId);
});

test('an existing V2 owner-verification key cannot be replaced through another enrollment approval',()=>{
 const f=fixture(),one=person('Mac1'),original=f.approve(one),altered={...f.plan(one),biometricKey:keyString(pair().publicKey)};
 const pending=f.stage(one,altered),review=f.call('review',[f.cid,pending.value.planId]);
 expect(f.call('approve',[f.cid,pending.value.planId,review.value.digest,review.value.challenge,review.value.revision],f.root,'owner').value.code).toBe('IDENTITY_CHANGED');
 expect(f.call('authorization',[f.cid],one,'operation').value).toEqual(original.value);
});

test('a stored plan policy/name change cannot produce a different signed review or authorization from the approved digest',()=>{
 for(const field of ['authenticationPolicy','name'] as const){
  const f=fixture(),one=person('Mac1'),pending=f.stage(one),stored=f.store.get<any>('access-plan:'+pending.value.planId);
  stored.plan[field]=field==='authenticationPolicy'?'unknown-policy':'Changed after prepare';f.store.put('access-plan:'+pending.value.planId,stored);
  expect(f.call('review',[f.cid,pending.value.planId]).kind).toBe('error');
  expect(f.store.get('access-policy:'+one.enrollment)).toBeUndefined();
 }
});

test('V2 owner proof cannot substitute for BIO-only administration, delegation enable or legacy BIO operations',()=>{
 const f=fixture(),one=person('Mac1'),oneAuth=f.approve(one),target=person('Mac2'),pending=f.stage(target);
 // Even a mistaken administrator bit cannot reinterpret the policy-bound key as a BIO key.
 const member=f.store.get<any>('member:'+one.enrollment);member.admin=true;f.store.put('member:'+one.enrollment,member);
 const review=f.call('review',[f.cid,pending.value.planId],one);
 expect(f.call('approve',[f.cid,pending.value.planId,review.value.digest,review.value.challenge,review.value.revision],one,'owner').value.code).toBe('BIOMETRIC_POLICY_REQUIRED');
 expect(f.call('approve-management',[f.cid,pending.value.planId,review.value.digest,review.value.challenge,review.value.revision,'unused'],one,'owner').value.code).toBe('BIOMETRIC_POLICY_REQUIRED');
 expect(f.call('owner-delegation-set',[f.cid,{version:1,enabled:true,expectedRevision:oneAuth.value.revision}],one,'owner').value.code).toBe('BIOMETRIC_POLICY_REQUIRED');
 expect(f.call('owner-recovery-request',[f.cid,f.root.enrollment],one,'operation').value.code).toBe('BIOMETRIC_POLICY_REQUIRED');
 const bytes=Buffer.from(JSON.stringify([1,'revoke',randomUUID(),f.now,randomBytes(32).toString('base64url'),one.enrollment,[f.cid,f.root.enrollment]]));
 const legacy=f.legacy.handle({payload:bytes.toString('base64url'),signature:f.signature(bytes,one,'owner',REQUEST_DOMAIN)},'fixture');
 expect(verifyEnvelope(legacy.envelope,f.issuerPublic)[4]).toBe('BIOMETRIC_POLICY_REQUIRED');
 expect(f.call('owner-delegation-set',[f.cid,{version:1,enabled:false,expectedRevision:oneAuth.value.revision}],one).kind).toBe('owner-delegation');
});

test('a V1 BIO source can approve app input recovery for a V2 receiver with explicit enrollment delegation',()=>{
 const f=fixture(),one=person('Mac1');f.approve(one);
 const requested=f.call('owner-recovery-request',[f.cid,one.enrollment],f.root,'operation');expect(requested.kind).toBe('owner-recovery');
 const published=f.call('owner-recovery-publish',[f.cid,requested.value.requestId,{version:1,action:'resume-input',holdGeneration:randomUUID(),connectionId:null,challenge:randomBytes(32).toString('base64url')}],one);expect(published.value.state).toBe('ready');
 const approved=f.call('owner-recovery-approve',[f.cid,requested.value.requestId,published.value.intent],f.root,'owner');expect(approved.value.state).toBe('approved');
 const source=verifyAccessEnvelope(approved.value.approval.source,f.issuerPublic)[4] as any,target=verifyAccessEnvelope(approved.value.approval.target,f.issuerPublic)[4] as any;
 expect(source.version).toBe(1);expect(target.version).toBe(2);expect(target.authenticationPolicy).toBe(MACOS_OWNER_PRESENCE_POLICY);
});

test('a safety poll for a V2 receiver keeps its policy in the signed SDK-consumed negative-control round',async()=>{
 const f=fixture(),one=person('Mac1'),auth=f.approve(one).value,activation= randomUUID();
 const r=f.call('receiver-safety-poll',[f.cid,activation,0,[],{observationSequence:1,power:'on',held:false,session:null}],one);
 expect(r.kind).toBe('safety-round');
 const reply=await CommunityAccessReply.verify(r.envelope,f.issuerPublic,r.id,f.now),fields=JSON.parse(Buffer.from(r.envelope.payload,'base64url').toString());
 // The exact original request nonce is issuer-bound in the round, not reconstructed by the client.
 const round=await CommunitySafetyRound.fromReply(reply,{origin:'https://policy-fixture.workers.dev',profileId:f.profile,issuerPublicKey:f.issuerPublic},
  {communityId:f.cid,profileId:f.profile,enrollmentId:one.enrollment!,deviceId:one.device,hostPublicKey:auth.hostPublicKey,keyEpoch:auth.keyEpoch,revision:auth.revision,policyDigest:safetyPolicyDigest(auth)},
  {requestId:r.id,nonce:(fields[4] as any).pollNonce,activationId:activation},f.now);
 expect(round.body.receiver.version).toBe(2);expect(communitySafetyPolicyDigest(round.body.receiver)).toBe(safetyPolicyDigest(auth));
});

test('actual disposable workerd carries mixed V1 BIO and V2 owner-policy desktops through the unchanged relay',async()=>{
 const child=Bun.spawn([process.execPath,'cloud/screen-community/tests/access-worker.mjs'],{cwd:resolve(import.meta.dir,'..'),stdin:'ignore',stdout:'pipe',stderr:'pipe'}),timer=setTimeout(()=>child.kill(),60_000);
 try{
  const [out,err,code]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text(),child.exited]);
  expect({code,output:out+'\n'+err}).toMatchObject({code:0});
  expect(out).toContain('mixed V1-BIO admin approves V2-OS-owner desktop');expect(out).toContain('outbound=0');
 }finally{clearTimeout(timer);}
},70_000);
