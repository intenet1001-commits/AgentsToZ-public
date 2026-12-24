// Disposable actual workerd/SQLite + real software signatures. No account, OS prompt, capture, input or live endpoint.
import {Miniflare,Log,LogLevel,Response as LocalResponse} from 'miniflare';
import {createHash,generateKeyPairSync,randomBytes,randomUUID,sign,verify} from 'node:crypto';
import {strict as assert} from 'node:assert';
import {mkdtemp,rm,appendFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CommunityAccessReply} from '../../../src/communityAccessClient.ts';
import {CommunitySafetyRound,communitySafetyPolicyDigest,verifyCommunitySafetyHostResult} from '../../../src/communityScreenSafetyClient.ts';
import {decodeWorkroomActivity,encodeFields,LABELS,WIRE,verifySignature} from '../../../supabase/functions/screen-push/protocol.ts';
const keys=()=>generateKeyPairSync('ec',{namedCurve:'prime256v1'});
function point(pub){const k=pub.export({format:'jwk'});return Buffer.concat([Buffer.from([4]),Buffer.from(k.x,'base64url'),Buffer.from(k.y,'base64url')]).toString('base64url');}
const person=name=>({name,device:randomUUID(),host:keys(),bio:keys(),op:keys(),ram:keys(),enrollment:null,observation:0});
const issuer=keys(),provider=keys(),productionProvider=keys(),profile=randomUUID(),root=person('Root'),host=person('Mac / 수신'),mobile=person('iPad / 관리'),topic='com.example.safety.mobile',stateKey=randomBytes(32).toString('base64url');
const temp=await mkdtemp(join(tmpdir(),'community-screen-safety-'));let service,mode='ok',rotate,flight=0,maximum=0,pollSequence=0;const pushes=[];
const signature=(key,domain,bytes)=>sign('sha256',Buffer.concat([Buffer.from(domain),bytes]),{key,dsaEncoding:'ieee-p1363'}).toString('base64url');
function request(v,op,args,who=root,role='host',actor=who.enrollment){const bytes=Buffer.from(JSON.stringify([v,op,randomUUID(),Date.now(),randomBytes(32).toString('base64url'),actor,args]));const domain=v===1?'agentstoz.screen-community.request/v1\0':'agentstoz.community-access.request/v2\0';return {payload:bytes.toString('base64url'),signature:signature(who[role].privateKey,domain,bytes),...(op==='bootstrap'?{hostSignature:signature(who.host.privateKey,domain,bytes)}:{})};}
async function run(v,request){const response=await service.dispatchFetch(`https://safety.invalid/v${v}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(request)}),envelope=await response.json();assert(envelope.payload);const bytes=Buffer.from(envelope.payload,'base64url'),domain=v===1?'agentstoz.screen-community.response/v1\0':'agentstoz.community-access.response/v2\0';assert(verify('sha256',Buffer.concat([Buffer.from(domain),bytes]),{key:issuer.publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(envelope.signature,'base64url')));const fields=JSON.parse(bytes);return {envelope,kind:fields[1],value:fields[4],fields};}
const call=(op,args,who=root,role='host',actor=who.enrollment)=>run(2,request(2,op,args,who,role,actor));
async function idle(){const ns=await service.getDurableObjectNamespace('REGISTRY');await ns.get(ns.idFromName('screen-community-registry-v1')).fixtureIdle();}
try{
 const built=await Bun.build({entrypoints:[new URL('../src/worker.ts',import.meta.url).pathname],target:'browser',external:['cloudflare:workers','node:*'],outdir:temp});assert(built.success);await appendFile(join(temp,'worker.js'),'\nexport class SafetyFixtureRegistry extends ScreenCommunityRegistry { async fixtureIdle() { await this.notificationDelivery; } }\n');
 const options={cf:false,scriptPath:join(temp,'worker.js'),modules:true,modulesRoot:temp,compatibilityDate:'2026-07-29',compatibilityFlags:['nodejs_compat'],port:0,host:'127.0.0.1',log:new Log(LogLevel.ERROR),durableObjects:{REGISTRY:{className:'SafetyFixtureRegistry',useSQLite:true}},durableObjectsPersist:join(temp,'do'),
  outboundService:async req=>{const deliveryMode=mode;++flight;maximum=Math.max(maximum,flight);try{const url=new URL(req.url);const production=url.host==='api.push.apple.com';assert.equal(url.host,production?'api.push.apple.com':'api.sandbox.push.apple.com');assert.equal(req.method,'POST');const jwt=req.headers.get('authorization').replace(/^bearer /,'').split('.');assert.equal(JSON.parse(Buffer.from(jwt[0],'base64url')).kid,production?'FAKEPROD01':'FAKESAFETY');assert(verify('sha256',Buffer.from(jwt.slice(0,2).join('.')),{key:(production?productionProvider:provider).publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(jwt[2],'base64url')));const body=await req.json();pushes.push({body,url:req.url,mode:deliveryMode});if(deliveryMode==='dead'&&rotate){const action=rotate;rotate=undefined;await action();}await new Promise(r=>setTimeout(r,5));return deliveryMode==='dead'?new LocalResponse(JSON.stringify({reason:'Unregistered'}),{status:410}):deliveryMode==='fail'?new LocalResponse(JSON.stringify({reason:'InternalServerError'}),{status:500}):new LocalResponse(null,{status:200});}finally{--flight;}},
  bindings:{COMMUNITY_ISSUER_JWK:JSON.stringify(issuer.privateKey.export({format:'jwk'})),COMMUNITY_STATE_KEY:stateKey,COMMUNITY_BOOTSTRAP_HOST:point(root.host.publicKey),COMMUNITY_BOOTSTRAP_VIEWER:point(root.bio.publicKey),COMMUNITY_BOOTSTRAP_PROFILE:profile,APNS_KEY_P8:provider.privateKey.export({format:'pem',type:'pkcs8'}),APNS_KEY_ID:'FAKESAFETY',APNS_PRODUCTION_KEY_P8:productionProvider.privateKey.export({format:'pem',type:'pkcs8'}),APNS_PRODUCTION_KEY_ID:'FAKEPROD01',APNS_TEAM_ID:'FAKETEAM01',APNS_TOPICS:topic}};
 service=new Miniflare(options);
 const boot=await run(1,request(1,'bootstrap',[profile,root.device,root.name,point(root.host.publicKey),point(root.bio.publicKey),'none','Fixture'],root,'bio',null));const cid=boot.fields[4];root.enrollment=boot.fields[6];
 const plan=(who,kind,caps)=>({version:1,profileId:profile,deviceId:who.device,name:who.name,kind,hostKey:point(who.host.publicKey),biometricKey:point(who.bio.publicKey),operationKey:point(who.op.publicKey),controlKey:null,agentDeviceId:null,capabilities:caps});
 async function enroll(who,kind,caps,admin=false){const prepared=await call('prepare',[plan(who,kind,caps)],who,'host',null);assert.equal(prepared.kind,'prepared');const review=(await call(admin?'review-management':'review',admin?[cid,prepared.value.planId,true]:[cid,prepared.value.planId])).value;const accepted=await call(admin?'approve-management':'approve',[cid,review.planId,review.digest,review.challenge,review.revision,...(admin?[review.management.digest]:[])],root,'bio');assert.equal(accepted.kind,'authorization');who.enrollment=accepted.value.enrollmentId;return accepted;}
 const receiverGrant=await enroll(host,'desktop',['screen.receive.view']);await enroll(mobile,'mobile',['screen.view'],true);
 const activation=randomUUID(),channel=randomUUID();const snapshot={power:'on',held:false,session:{channelId:channel,controllerEnrollmentId:mobile.enrollment,since:Date.now()}};
 const poll=(results=[],state=snapshot)=>call('receiver-safety-poll',[cid,activation,0,results,{...state,observationSequence:++pollSequence}],host);
 assert.equal((await poll()).value.watchers.length,0);
 async function observation(){const auth=(await call('authorization',[cid],mobile,'op')).value;return {sequence:++mobile.observation,policyDigest:communitySafetyPolicyDigest(auth),keyEpoch:auth.keyEpoch};}
 async function subscribe(token='ab'.repeat(32)){const result=await call('screen-safety-subscribe',[cid,{token,environment:'sandbox',topic},await observation()],mobile,'op');assert.equal(result.kind,'safety-subscribed');return result;}
 const subscribed=await subscribe();assert.equal((await poll()).value.watchers[0].subscriptionGeneration,subscribed.value.subscriptionGeneration);
 const use=await call('session-open',[cid,point(mobile.ram.publicKey),['screen.view']],mobile,'bio');mobile.useId=use.value.sessionId;
 const status=await call('screen-safety-state',[cid,mobile.useId,host.enrollment],mobile,'ram');assert.equal(status.value.state.session.channelId,channel);
 const original=request(2,'screen-safety-stop',[cid,mobile.useId,host.enrollment,activation,{action:'end',targetEnrollmentId:null,expectedSessionId:channel}],mobile,'ram'),queued=await run(2,original);assert.equal(queued.value.state,'queued');assert.deepEqual((await run(2,original)).envelope,queued.envelope);
 const pollRequest=request(2,'receiver-safety-poll',[cid,activation,0,[],{...snapshot,observationSequence:++pollSequence}],host),round=await run(2,pollRequest),pollFields=JSON.parse(Buffer.from(pollRequest.payload,'base64url'));
 const a={origin:'https://safety-fixture.workers.dev',profileId:profile,issuerPublicKey:point(issuer.publicKey)},receiver=round.value.receiver;
 const verified=await CommunityAccessReply.verify(round.envelope,a.issuerPublicKey,pollFields[2]);const parsed=await CommunitySafetyRound.fromReply(verified,a,{communityId:cid,profileId:profile,enrollmentId:host.enrollment,deviceId:host.device,hostPublicKey:point(host.host.publicKey),keyEpoch:receiver.keyEpoch,revision:receiver.revision,policyDigest:communitySafetyPolicyDigest(receiver)},{requestId:pollFields[2],nonce:pollFields[4],activationId:activation});assert.equal(parsed.body.commands[0].commandId,queued.value.commandId);
 const resultBytes=Buffer.from(JSON.stringify([1,cid,host.enrollment,activation,queued.value.commandId,'ended',Date.now()])),result={payload:resultBytes.toString('base64url'),signature:signature(host.host.privateKey,'agentstoz.community-screen-safety.result/v1\0',resultBytes)};
 const delivered=await poll([result]);assert.equal(delivered.kind,'safety-round',JSON.stringify(delivered.value));assert.equal((await poll()).value.commands.length,0);const receipt=await call('screen-safety-result',[cid,mobile.useId,queued.value.commandId],mobile,'ram');assert.deepEqual(receipt.value.result,result);
 assert.equal((await verifyCommunitySafetyHostResult(result,{communityId:cid,receiverEnrollmentId:host.enrollment,activationId:activation,commandId:queued.value.commandId,hostPublicKey:point(host.host.publicKey),action:'end',acceptedAt:parsed.body.commands[0].acceptedAt,expiresAt:parsed.body.commands[0].expiresAt})).outcome,'ended');
 // Common-only self subscription receives the v2 registration notice without the legacy BIO subscription path.
 const joining=person('Another Mac');assert.equal((await call('prepare',[plan(joining,'desktop',['screen.receive.view'])],joining,'host',null)).kind,'prepared');await idle();assert(pushes.some(p=>p.body.communityEnrollment));
 assert.equal((await call('receiver-safety-event',[cid,activation,randomUUID(),'connection',mobile.enrollment],host)).value.state,'queued');await idle();const event=pushes.find(p=>p.body.communityScreenSafety);assert(event);const eventBytes=Buffer.from(event.body.communityScreenSafety.payload,'base64url');assert(verify('sha256',Buffer.concat([Buffer.from('agentstoz.community-screen-safety.notice/v1\0'),eventBytes]),{key:issuer.publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(event.body.communityScreenSafety.signature,'base64url')));
 mode='fail';await call('receiver-safety-event',[cid,activation,randomUUID(),'security',null],host);await idle();assert.equal((await poll()).value.watchers.length,1,'transient APNs failure is advisory, not a readiness latch');
 mode='dead';rotate=async()=>{await subscribe('ef'.repeat(32));};await call('receiver-safety-event',[cid,activation,randomUUID(),'enrollment',null],host);await idle();mode='ok';assert.equal((await poll()).value.watchers.length,1,'old 410 cannot delete the replacement generation');
 const delayed=request(2,'screen-safety-subscribe',[cid,{token:'cd'.repeat(32),environment:'sandbox',topic},await observation()],mobile,'op');const removed=await call('screen-safety-subscribe',[cid,null,await observation()],mobile,'op');assert.equal(removed.value.subscriptionGeneration,null);assert.equal((await run(2,delayed)).value.code,'SUBSCRIPTION_OBSERVATION_STALE');assert.equal((await poll()).value.watchers.length,0);
 // A regular iPhone that can view screens watches both updated Macs without a QR or admin grant.
 const phone=person('iPhone / 일반 회원'),otherMac=person('Mac / 다른 수신'),controller=person('Mac / 조작');
 await enroll(phone,'mobile',['screen.view']);await enroll(otherMac,'desktop',['screen.receive.view']);await enroll(controller,'desktop',['screen.view']);
 const phoneAuth=(await call('authorization',[cid],phone,'op')).value;
 const memberSubscription=await call('screen-safety-subscribe',[cid,{token:'12'.repeat(32),environment:'production',topic},{sequence:1,policyDigest:communitySafetyPolicyDigest(phoneAuth),keyEpoch:phoneAuth.keyEpoch}],phone,'op');
 assert.equal(memberSubscription.kind,'safety-subscribed');
 const phoneUse=(await call('session-open',[cid,point(phone.ram.publicKey),['screen.view']],phone,'bio')).value.sessionId;
 const desktopSnapshot={...snapshot,session:{...snapshot.session,controllerEnrollmentId:controller.enrollment}};
 const memberPollRequest=request(2,'receiver-safety-poll',[cid,activation,0,[],{...desktopSnapshot,observationSequence:++pollSequence},true],host);
 const memberRound=await run(2,memberPollRequest);
 assert.equal(memberRound.kind,"safety-round",JSON.stringify(memberRound.value));
 assert.deepEqual(memberRound.value.watchers.map(w=>[w.enrollmentId,w.administrator]),[[phone.enrollment,false]]);
 const otherActivation=randomUUID();
 assert.deepEqual((await call('receiver-safety-poll',[cid,otherActivation,0,[],{...desktopSnapshot,observationSequence:1},true],otherMac)).value.watchers.map(w=>w.enrollmentId),[phone.enrollment]);
 const phoneState=await call('screen-safety-state',[cid,phoneUse,host.enrollment],phone,'ram');
 assert.equal(phoneState.value.state.session.channelId,channel);
 const memberStop=(action,targetEnrollmentId,expectedSessionId)=>call('screen-safety-stop',[cid,phoneUse,host.enrollment,activation,{action,targetEnrollmentId,expectedSessionId}],phone,'ram');
 assert.equal((await memberStop('turnOff',null,null)).value.code,'ADMIN_REQUIRED');
 assert.equal((await memberStop('revoke',controller.enrollment,null)).value.code,'ADMIN_REQUIRED');
 assert.equal((await memberStop('end',null,randomUUID())).value.code,'STALE_SAFETY_SESSION');
 const memberEnd=await memberStop('end',null,channel);
 assert.equal(memberEnd.value.state,'queued');
 const memberCommandPoll=request(2,'receiver-safety-poll',[cid,activation,0,[],{...desktopSnapshot,observationSequence:++pollSequence},true],host);
 const memberCommandRound=await run(2,memberCommandPoll),memberCommandFields=JSON.parse(Buffer.from(memberCommandPoll.payload,'base64url')),memberReceiver=memberCommandRound.value.receiver;
 const memberVerified=await CommunityAccessReply.verify(memberCommandRound.envelope,a.issuerPublicKey,memberCommandFields[2]);
 const memberParsed=await CommunitySafetyRound.fromReply(memberVerified,a,{communityId:cid,profileId:profile,enrollmentId:host.enrollment,deviceId:host.device,hostPublicKey:point(host.host.publicKey),keyEpoch:memberReceiver.keyEpoch,revision:memberReceiver.revision,policyDigest:communitySafetyPolicyDigest(memberReceiver)},{requestId:memberCommandFields[2],nonce:memberCommandFields[4],activationId:activation});
 assert.equal(memberParsed.body.commands[0].commandId,memberEnd.value.commandId);
 const pushStart=pushes.length;
 await call('receiver-safety-event',[cid,activation,randomUUID(),'connection',controller.enrollment],host);
 await call('receiver-safety-event',[cid,activation,randomUUID(),'security',controller.enrollment],host);await idle();
 const memberNotices=pushes.slice(pushStart).filter(p=>p.body.communityScreenSafety).map(p=>JSON.parse(Buffer.from(p.body.communityScreenSafety.payload,'base64url'))[8]);
 assert.deepEqual(memberNotices,['connection']);
 assert(pushes.slice(pushStart).some(p=>p.body.communityScreenSafety&&new URL(p.url).host==='api.push.apple.com'));
 const oldRound=await poll([],desktopSnapshot);
 assert.deepEqual(oldRound.value.watchers,[]);assert.deepEqual(oldRound.value.commands,[]);
 assert.equal((await call('screen-safety-state',[cid,phoneUse,host.enrollment],phone,'ram')).value.state,null);
 // Safety subscription alone sends no Workroom events. This phone explicitly authorizes the selected Mac.
 const recipient=createHash('sha256').update(Buffer.from(point(phone.bio.publicKey),'base64url')).digest('hex');
 const workroomTargets=async (sender=host)=>(await call('workroom-push-targets',[cid],sender)).value.recipientIds;
 assert.deepEqual(await workroomTargets(),[]);
 const opts={token:'34'.repeat(32),environment:'production',topic};
 const workroomSubscribe=(sequence,options=opts,role='bio')=>call('workroom-push-subscribe',[cid,host.enrollment,options,sequence],phone,role);
 assert.equal((await workroomSubscribe(1,opts,'op')).value.code,'INVALID_PROOF');
 assert.equal((await workroomSubscribe(1)).kind,'workroom-push-subscription');
 const workroomStatus=()=>call('workroom-push-status',[cid,host.enrollment],phone,'op');
 const workroomState=await workroomStatus();
 assert.equal(workroomState.value.sequence,1);
 assert.equal(workroomState.value.expiresAt-workroomState.value.enabledAt,30*86400_000);
 assert.equal(workroomState.value.token,undefined);
 assert.deepEqual(await workroomTargets(),[recipient]);
 assert.deepEqual(await workroomTargets(otherMac),[]);
 const uint64=value=>{const b=Buffer.alloc(8);b.writeBigUInt64BE(BigInt(value));return b;};
 const session=Buffer.from('90'.repeat(16),'hex');
 function workroomEvent(sender=host,ids=Buffer.from(recipient,'hex'),observedAt=Date.now()){
   const bytes=encodeFields([Buffer.from(LABELS.workroom),Buffer.from(point(sender.host.publicKey),'base64url'),Buffer.from(sender.name),
     Buffer.from([1]),session,uint64(7),Buffer.from('QA'),uint64(observedAt),ids,uint64(Date.now()),randomBytes(WIRE.nonce)]);
   return [Buffer.from(bytes).toString('base64url'),signature(sender.host.privateKey,'',Buffer.from(bytes))];
 }
 const workroomPushes=()=>pushes.filter(p=>p.body.workroom);
 const startWorkroomCount=workroomPushes().length;
 assert.equal((await call('workroom-push-publish',[cid,...workroomEvent(otherMac)],otherMac)).value.queued,0);
 assert.equal((await call('workroom-push-publish',[cid,...workroomEvent(host,randomBytes(WIRE.id))],host)).value.queued,0);
 assert.equal((await call('workroom-push-publish',[cid,...workroomEvent(otherMac)],host)).value.code,'INVALID_WORKROOM_EVENT_PROOF');
 assert.equal((await call('workroom-push-publish',[cid,...workroomEvent(host,Buffer.from(recipient,'hex'),Date.now()-3*3600_000)],host)).value.code,'WORKROOM_EVENT_EXPIRED');
 const signedEvent=workroomEvent();
 const publishRequest=request(2,'workroom-push-publish',[cid,...signedEvent],host);
 const publishResult=await run(2,publishRequest);
 assert.deepEqual(publishResult.value,{requested:1,queued:1});
 assert.deepEqual((await run(2,publishRequest)).envelope,publishResult.envelope);
 assert.equal((await call('workroom-push-publish',[cid,...signedEvent],host)).value.code,'WORKROOM_EVENT_REPLAY');
 await idle();
 assert.equal(workroomPushes().length,startWorkroomCount+1);
 const actual=workroomPushes().at(-1);
 assert.equal(new URL(actual.url).host,'api.push.apple.com');
 assert.equal(new URL(actual.url).pathname,`/3/device/${opts.token}`);
 assert.deepEqual(Object.keys(actual.body).sort(),['aps','workroom']);
 const receivedMessage=Buffer.from(actual.body.workroom.m,'base64'),receivedSignature=Buffer.from(actual.body.workroom.s,'base64');
 const received=decodeWorkroomActivity(receivedMessage);
 assert(await verifySignature(received.macKey,receivedMessage,receivedSignature));
 assert.equal(received.macName,host.name);
 assert.equal(Buffer.from(received.session).toString('hex'),session.toString('hex'));
 assert.equal(received.turn,7);
 assert.deepEqual(received.recipients.map(id=>Buffer.from(id).toString('hex')),[recipient]);
 mode='dead';
 rotate=async()=>{assert.equal((await workroomSubscribe(2,{...opts,token:'56'.repeat(32)})).kind,'workroom-push-subscription');};
 assert.equal((await call('workroom-push-publish',[cid,...workroomEvent()],host)).value.queued,1);
 await idle();mode='ok';
 assert.deepEqual(await workroomTargets(),[recipient],'a delayed 410 cannot remove the replacement registration');
 assert.equal((await workroomSubscribe(3,null)).value.generation,null);
 assert.deepEqual((await workroomStatus()).value,{hostId:host.enrollment,sequence:3,generation:null,enabledAt:null,expiresAt:null});
 assert.equal((await workroomSubscribe(2)).value.code,'WORKROOM_PUSH_SUBSCRIPTION_STALE');
 assert.deepEqual(await workroomTargets(),[]);
 assert.equal((await call('workroom-push-publish',[cid,...workroomEvent()],host)).value.queued,0);
 // Restart the actual workerd instance over the same disposable SQLite and recover the original result, never resubmit an effect.
 await idle();await service.dispose();service=new Miniflare(options);const recovered=await call('screen-safety-result',[cid,mobile.useId,queued.value.commandId],mobile,'ram');assert.deepEqual(recovered.value.result,result);assert.equal(maximum<=4,true);
 console.log('PASS: actual workerd/SQLite common-only safety, SDK mutual proof consumption, original stop/result, durable restart recovery, v2 notice without legacy subscription, event-only APNs, advisory500, rotating-token410 and delayed subscribe fence; no live networking');
 console.log('PASS: Workroom APNs uses an independently opted-in Mac, checked session and recipient, exact request replay, an expiry fence and a rotating token');
}finally{await service?.dispose();await rm(temp,{recursive:true,force:true});}
