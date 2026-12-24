// Actual workerd/SQLite with local-only APNs interception; software identities, no account, device or production data.
import {Miniflare,Log,LogLevel,Response as LocalResponse} from 'miniflare';
import {generateKeyPairSync,randomBytes,randomUUID,sign,verify} from 'node:crypto';
import {strict as assert} from 'node:assert';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const keys=()=>generateKeyPairSync('ec',{namedCurve:'prime256v1'});
function point(key){const k=key.export({format:'jwk'});return Buffer.concat([Buffer.from([4]),Buffer.from(k.x,'base64url'),Buffer.from(k.y,'base64url')]).toString('base64url');}
const issuer=keys(),provider=keys(),profile=randomUUID(),topic='com.example.fixture.mobile';
const device=(name,kind='desktop')=>({name,kind,host:keys(),bio:keys(),op:keys(),device:randomUUID(),enrollment:null});
const admin=device('3호'),member=device('Member iPad','mobile'),stranger=device('Stranger','mobile'),guest=device('Invited iPad','mobile'),owner=device('Owner new Mac');
const temp=await mkdtemp(join(tmpdir(),'community-enrollment-gate-'));const pushes=[];let service;
const sig=(key,domain,bytes)=>sign('sha256',Buffer.concat([Buffer.from(domain),bytes]),{key,dsaEncoding:'ieee-p1363'}).toString('base64url');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
try{
 const built=await Bun.build({entrypoints:[new URL('../src/worker.ts',import.meta.url).pathname],target:'browser',external:['cloudflare:workers','node:*'],outdir:temp});assert(built.success);
 service=new Miniflare({cf:false,scriptPath:join(temp,'worker.js'),modules:true,modulesRoot:temp,compatibilityDate:'2026-07-29',compatibilityFlags:['nodejs_compat'],port:0,host:'127.0.0.1',log:new Log(LogLevel.ERROR),durableObjects:{REGISTRY:{className:'ScreenCommunityRegistry',useSQLite:true}},
  // Every outbound request must be the local APNs stand-in; nothing reaches Apple or a backend.
  outboundService:async request=>{const url=new URL(request.url);assert.equal(url.host,'api.sandbox.push.apple.com');pushes.push(await request.json());return new LocalResponse(null,{status:200});},
  bindings:{COMMUNITY_ISSUER_JWK:JSON.stringify(issuer.privateKey.export({format:'jwk'})),COMMUNITY_STATE_KEY:randomBytes(32).toString('base64url'),COMMUNITY_BOOTSTRAP_HOST:point(admin.host.publicKey),COMMUNITY_BOOTSTRAP_VIEWER:point(admin.bio.publicKey),COMMUNITY_BOOTSTRAP_PROFILE:profile,
   APNS_KEY_P8:provider.privateKey.export({format:'pem',type:'pkcs8'}),APNS_KEY_ID:'FAKEKEY001',APNS_TEAM_ID:'FAKETEAM01',APNS_TOPICS:topic}});
 function envelope(v,op,args,key,actor){
  const bytes=Buffer.from(JSON.stringify([v,op,randomUUID(),Date.now(),randomBytes(32).toString('base64url'),actor,args])),domain=v===1?'agentstoz.screen-community.request/v1\0':'agentstoz.community-access.request/v2\0';
  return {payload:bytes.toString('base64url'),signature:sig(key,domain,bytes),...(op==='bootstrap'?{hostSignature:sig(admin.host.privateKey,domain,bytes)}:{})};
 }
 async function run(v,body){const response=await service.dispatchFetch(`https://community.invalid/v${v}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const wrapped=await response.json();assert(wrapped.payload,'signed response required');const bytes=Buffer.from(wrapped.payload,'base64url'),domain=v===1?'agentstoz.screen-community.response/v1\0':'agentstoz.community-access.response/v2\0';assert(verify('sha256',Buffer.concat([Buffer.from(domain),bytes]),{key:issuer.publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(wrapped.signature,'base64url')));return {status:response.status,body:JSON.parse(bytes)};}
 const v2=(op,args,key,actor=null)=>run(2,envelope(2,op,args,key,actor));
 const refusal=result=>result.body[1]==='error'?result.body[4]?.code:`not refused: ${result.body[1]}`;
 function plan(who,overrides={}){return {version:1,profileId:profile,deviceId:who.device,name:who.name,kind:who.kind,hostKey:point(who.host.publicKey),biometricKey:point(who.bio.publicKey),operationKey:point(who.op.publicKey),controlKey:null,agentDeviceId:null,capabilities:['screen.view'],...overrides};}
 /** Waits long enough for the durable alarm to deliver anything that was queued, then checks the exact count. */
 async function settle(count){const end=Date.now()+5000;while(pushes.length<count&&Date.now()<end)await sleep(20);await sleep(1500);assert.equal(pushes.length,count);}
 // The admin: legacy bootstrap, then its own v2 policy through the approval path, then its phone's push subscription.
 const boot=await run(1,envelope(1,'bootstrap',[profile,admin.device,admin.name,point(admin.host.publicKey),point(admin.bio.publicKey),'none','Fixture'],admin.bio.privateKey,null));
 const cid=boot.body[4];admin.enrollment=boot.body[6];
 async function approve(p,who){
  const review=(await v2('review',[cid,p.planId],admin.host.privateKey,admin.enrollment)).body[4];
  const done=await v2('approve',[cid,p.planId,review.digest,review.challenge,review.revision],admin.bio.privateKey,admin.enrollment);assert.equal(done.body[1],'authorization');who.enrollment=done.body[4].enrollmentId;
 }
 await approve((await v2('prepare',[{...plan(admin),capabilities:['screen.view','screen.control','screen.receive.view','screen.receive.control']}],admin.host.privateKey)).body[4],admin);
 assert.equal((await run(1,envelope(1,'push-register',[cid,'ab'.repeat(32),'sandbox',topic],admin.bio.privateKey,admin.enrollment))).body[1],'push-registered');

 // 1. Default: open, exactly as before. An uninvited request is queued and announced; a member joins by approval.
 const initial=await v2('enrollment-mode',[cid],admin.host.privateKey,admin.enrollment);
 assert.equal(initial.body[1],'enrollment-mode');assert.deepEqual(initial.body[4],{communityId:cid,enrollment:'open',revision:0,changedAt:null});
 const open=await v2('prepare',[plan(member)],member.host.privateKey);assert.equal(open.body[1],'prepared','default mode admits an uninvited request');
 await settle(1);await approve(open.body[4],member);

 // 2. Only an admin, with its biometric key, changes the mode.
 assert.equal(refusal(await v2('enrollment-mode',[cid,'invite-only'],member.bio.privateKey,member.enrollment)),'ADMIN_REQUIRED');
 assert.equal(refusal(await v2('enrollment-mode',[cid,'invite-only'],admin.host.privateKey,admin.enrollment)),'INVALID_PROOF');
 assert.equal(refusal(await v2('enrollment-mode',[cid,'closed'],admin.bio.privateKey,admin.enrollment)),'INVALID_ENROLLMENT_MODE');
 assert.equal(refusal(await v2('enrollment-mode',[cid,'invite-only'],stranger.bio.privateKey)),'NOT_ENROLLED');
 const closed=await v2('enrollment-mode',[cid,'invite-only'],admin.bio.privateKey,admin.enrollment);
 assert.equal(closed.body[4].enrollment,'invite-only');assert.equal(closed.body[4].revision,1);

 // 3. Invite-only: an uninvited request is a definite refusal; nothing is queued, listed or announced.
 const uninvited=await v2('prepare',[plan(stranger)],stranger.host.privateKey);
 assert.equal(uninvited.status,400);assert.equal(refusal(uninvited),'ENROLLMENT_INVITE_REQUIRED');
 const legacyEntry=await run(1,envelope(1,'entry',[profile,stranger.device,stranger.name,point(stranger.host.publicKey),point(stranger.bio.publicKey),'none',cid,'ios'],stranger.host.privateKey,null));
 assert.equal(legacyEntry.body.at(-1),'ENROLLMENT_INVITE_REQUIRED','the older public request path is closed as well');
 assert.deepEqual((await v2('list',[cid],admin.host.privateKey,admin.enrollment)).body[4],[]);
 await settle(1);
 // An admin's invitation lets exactly one plan ask; the admin still approves it and hears about it like any request.
 assert.equal(refusal(await v2('enrollment-invite',[cid],member.host.privateKey,member.enrollment)),'ADMIN_REQUIRED');
 const invitation=(await v2('enrollment-invite',[cid],admin.host.privateKey,admin.enrollment)).body;
 assert.equal(invitation[1],'enrollment-invite');const invite=invitation[4].invite;assert.match(invite,/^[A-Za-z0-9_-]{43}$/);assert.equal(invitation[4].profileId,profile);
 const invited=await v2('prepare',[plan(guest),invite],guest.host.privateKey);assert.equal(invited.body[1],'prepared');
 await settle(2);assert.equal(JSON.parse(Buffer.from(pushes[1].communityEnrollment.payload,'base64url'))[2],invited.body[4].planId);
 assert.deepEqual((await v2('list',[cid],admin.host.privateKey,admin.enrollment)).body[4].map(p=>p.planId),[invited.body[4].planId]);
 assert.equal(refusal(await v2('prepare',[plan(stranger),invite],stranger.host.privateKey)),'ENROLLMENT_INVITE_INVALID','an invitation is used once');
 assert.equal(refusal(await v2('prepare',[plan(stranger),randomBytes(32).toString('base64url')],stranger.host.privateKey)),'ENROLLMENT_INVITE_INVALID');
 // A current member updating its own plan is not a stranger and needs no invitation.
 assert.equal((await v2('prepare',[plan(member,{name:'Member iPad renamed'})],member.host.privateKey)).body[1],'prepared');

 // 4. Back to open: the same uninvited request is admitted again.
 assert.equal((await v2('enrollment-mode',[cid,'open'],admin.bio.privateKey,admin.enrollment)).body[4].revision,2);
 assert.equal((await v2('prepare',[plan(stranger)],stranger.host.privateKey)).body[1],'prepared');

 // 5. A flood from other keys uses up only those keys' turns; the owner's new Mac still asks (was 6 a minute for everyone).
 // Twenty keys each re-send their queued plan up to their own six a minute: 120 requests, the community ceiling, which a
 // re-send no longer spends (2026-11-10 review: it did, and the owner's request was RATE_LIMITED).
 if(60_000-Date.now()%60_000<30_000)await sleep(60_000-Date.now()%60_000+50); // the whole flood falls in one rate minute
 const pair=device('Flood pair'),second=plan({...pair,device:randomUUID()});
 assert.equal((await v2('prepare',[plan(pair)],pair.host.privateKey)).body[1],'prepared');
 assert.equal((await v2('prepare',[second],pair.host.privateKey)).body[1],'prepared');
 assert.equal(refusal(await v2('prepare',[plan({...pair,device:randomUUID()})],pair.host.privateKey)),'TOO_MANY_REQUESTS','one key holds at most two open requests');
 for(let i=0;i<20;i++){
  const flood=device(`Flood ${i}`),first=plan(flood);
  const queued=await v2('prepare',[first],flood.host.privateKey);assert.equal(queued.body[1],'prepared');
  for(let n=0;n<5;n++)assert.equal((await v2('prepare',[first],flood.host.privateKey)).body[4].planId,queued.body[4].planId,'a re-send answers with the queued plan');
  assert.equal(refusal(await v2('prepare',[first],flood.host.privateKey)),'RATE_LIMITED','six requests a minute per key');
 }
 const own=await v2('prepare',[plan(owner)],owner.host.privateKey);
 assert.equal(own.body[1],'prepared',`the owner's key is not blocked by the flood: ${JSON.stringify(own.body[4])}`);
 console.log('PASS: actual workerd/SQLite enrollment gate: per-key prepare limits survive a twenty-key re-send flood, default open mode is unchanged, admin-only biometric mode change, invite-only refuses uninvited v2/v1 requests without queueing or announcing them, and a one-use admin invitation is admitted; no live networking');
}finally{await service?.dispose();await rm(temp,{recursive:true,force:true});}
