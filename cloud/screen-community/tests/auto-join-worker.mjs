// Actual workerd/SQLite with a local fake backend and local APNs interception; no account, device or production data.
import {Miniflare,Log,LogLevel,Response as LocalResponse} from 'miniflare';
import {generateKeyPairSync,randomBytes,randomUUID,sign,verify,createHash} from 'node:crypto';
import {strict as assert} from 'node:assert';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {accessPlanBytes} from '../src/accessProtocol.ts';
const keys=()=>generateKeyPairSync('ec',{namedCurve:'prime256v1'});
function point(key){const k=key.export({format:'jwk'});return Buffer.concat([Buffer.from([4]),Buffer.from(k.x,'base64url'),Buffer.from(k.y,'base64url')]).toString('base64url');}
const issuer=keys(),provider=keys(),profile=randomUUID(),topic='com.example.fixture.mobile',backend='https://fixture-backend.example',publishable='sb_publishable_fixtureKeyForTestsOnly';
const device=(name)=>({name,host:keys(),bio:keys(),op:keys(),device:randomUUID(),enrollment:null});
const admin=device('3호'),one=device('1호'),two=device('2호');
const temp=await mkdtemp(join(tmpdir(),'community-auto-join-'));
const tickets=new Map(),backendCalls=[],pushes=[];let service,backendMode='ok';
const sig=(key,domain,bytes)=>sign('sha256',Buffer.concat([Buffer.from(domain),bytes]),{key,dsaEncoding:'ieee-p1363'}).toString('base64url');
const digestOf=plan=>createHash('sha256').update(accessPlanBytes(plan)).digest('hex');
try{
 const built=await Bun.build({entrypoints:[new URL('../src/worker.ts',import.meta.url).pathname],target:'browser',external:['cloudflare:workers','node:*'],outdir:temp});assert(built.success);
 service=new Miniflare({cf:false,scriptPath:join(temp,'worker.js'),modules:true,modulesRoot:temp,compatibilityDate:'2026-07-29',compatibilityFlags:['nodejs_compat'],port:0,host:'127.0.0.1',log:new Log(LogLevel.ERROR),durableObjects:{REGISTRY:{className:'ScreenCommunityRegistry',useSQLite:true}},
  outboundService:async request=>{
   const url=new URL(request.url);
   if(url.origin===backend){
    assert.equal(url.pathname,'/rest/v1/rpc/portmgr_consume_community_join_ticket');assert.equal(request.method,'POST');
    assert.equal(request.headers.get('apikey'),publishable);assert.equal(request.headers.get('authorization'),null,'only the publishable key goes out');
    const body=await request.json();backendCalls.push(body);
    if(backendMode==='down')return new LocalResponse(JSON.stringify({message:'unavailable'}),{status:503});
    const t=tickets.get(body.p_ticket),ok=!!t&&!t.consumed&&t.profile===body.p_profile&&t.digest===body.p_digest;if(ok)t.consumed=true;
    return new LocalResponse(JSON.stringify(ok),{status:200,headers:{'content-type':'application/json'}});
   }
   assert.equal(url.host,'api.sandbox.push.apple.com');pushes.push({body:await request.json(),topic:request.headers.get('apns-topic')});return new LocalResponse(null,{status:200});
  },
  bindings:{COMMUNITY_ISSUER_JWK:JSON.stringify(issuer.privateKey.export({format:'jwk'})),COMMUNITY_STATE_KEY:randomBytes(32).toString('base64url'),COMMUNITY_BOOTSTRAP_HOST:point(admin.host.publicKey),COMMUNITY_BOOTSTRAP_VIEWER:point(admin.bio.publicKey),COMMUNITY_BOOTSTRAP_PROFILE:profile,
   APNS_KEY_P8:provider.privateKey.export({format:'pem',type:'pkcs8'}),APNS_KEY_ID:'FAKEKEY001',APNS_TEAM_ID:'FAKETEAM01',APNS_TOPICS:topic,
   COMMUNITY_AUTO_JOIN_PROFILE:profile,COMMUNITY_AUTO_JOIN_GENERATION:'g1',SUPABASE_URL:backend,SUPABASE_PUBLISHABLE_KEY:publishable}});
 function envelope(v,op,args,key,actor,id=randomUUID(),nonce=randomBytes(32).toString('base64url')){
  const bytes=Buffer.from(JSON.stringify([v,op,id,Date.now(),nonce,actor,args])),domain=v===1?'agentstoz.screen-community.request/v1\0':'agentstoz.community-access.request/v2\0';
  return {payload:bytes.toString('base64url'),signature:sig(key,domain,bytes)};
 }
 async function run(v,body){const response=await service.dispatchFetch(`https://community.invalid/v${v}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const wrapped=await response.json();assert(wrapped.payload,'signed response required');const bytes=Buffer.from(wrapped.payload,'base64url'),domain=v===1?'agentstoz.screen-community.response/v1\0':'agentstoz.community-access.response/v2\0';assert(verify('sha256',Buffer.concat([Buffer.from(domain),bytes]),{key:issuer.publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(wrapped.signature,'base64url')));return {status:response.status,envelope:wrapped,body:JSON.parse(bytes)};}
 function plan(who){return {version:1,profileId:profile,deviceId:who.device,name:who.name,kind:'desktop',hostKey:point(who.host.publicKey),biometricKey:point(who.bio.publicKey),operationKey:point(who.op.publicKey),controlKey:null,agentDeviceId:null,capabilities:['screen.view','screen.control','screen.receive.view','screen.receive.control']};}
 // Bootstrap admin (legacy) and its own v2 policy through the approval path.
 const bootBytes=Buffer.from(JSON.stringify([1,'bootstrap',randomUUID(),Date.now(),randomBytes(32).toString('base64url'),null,[profile,admin.device,admin.name,point(admin.host.publicKey),point(admin.bio.publicKey),'none','Fixture']]));
 const boot=await run(1,{payload:bootBytes.toString('base64url'),signature:sig(admin.bio.privateKey,'agentstoz.screen-community.request/v1\0',bootBytes),hostSignature:sig(admin.host.privateKey,'agentstoz.screen-community.request/v1\0',bootBytes)});
 const cid=boot.body[4];admin.enrollment=boot.body[6];
 const prepared=(await run(2,envelope(2,'prepare',[plan(admin)],admin.host.privateKey,null))).body[4];
 const review=(await run(2,envelope(2,'review',[cid,prepared.planId],admin.host.privateKey,admin.enrollment))).body[4];
 assert.equal((await run(2,envelope(2,'approve',[cid,prepared.planId,review.digest,review.challenge,review.revision],admin.bio.privateKey,admin.enrollment))).body[1],'authorization');
 // Subscribed after its own approval, so the only pushes below are join notices.
 assert.equal((await run(1,envelope(1,'push-register',[cid,'ab'.repeat(32),'sandbox',topic],admin.bio.privateKey,admin.enrollment))).body[1],'push-registered');
 /** What the main app writes with the backend key, then the Viewer's signed request. */
 function autoJoin(who,{issue=true,ownerKey=who.bio.privateKey,ticketId=randomUUID()}={}){
  const p=plan(who),digest=digestOf(p),id=randomUUID(),nonce=randomBytes(32).toString('base64url');
  if(issue)tickets.set(ticketId,{profile,digest,consumed:false});
  const owner=sig(ownerKey,'agentstoz.community-access.auto-join/v1\0',Buffer.from(JSON.stringify([1,id,nonce,profile,digest,ticketId])));
  return {ticketId,body:envelope(2,'auto-join',[p,ticketId,owner],who.host.privateKey,null,id,nonce)};
 }
 async function waitPushes(count){const end=Date.now()+7000;while(pushes.length<count&&Date.now()<end)await new Promise(r=>setTimeout(r,10));assert.equal(pushes.length,count);}

 // 1. The new Mac joins: the ticket is consumed once, the admin's phone hears a generic notice, a replay needs no backend.
 const first=autoJoin(one),joined=await run(2,first.body);
 assert.equal(joined.body[1],'authorization',JSON.stringify(joined.body[4]));assert.equal(joined.body[4].deviceId,one.device);one.enrollment=joined.body[4].enrollmentId;
 assert.deepEqual(backendCalls,[{p_ticket:first.ticketId,p_profile:profile,p_digest:digestOf(plan(one))}]);assert(tickets.get(first.ticketId).consumed);
 await waitPushes(1);assert.equal(pushes[0].topic,topic);assert.equal(pushes[0].body.aps['thread-id'],'community-join');
 assert(!JSON.stringify(pushes[0].body).includes('1호'),'the push names no device');assert.deepEqual(Object.keys(pushes[0].body),['aps']);
 assert.deepEqual((await run(2,first.body)).envelope,joined.envelope,'a replay returns the stored receipt');assert.equal(backendCalls.length,1,'a replay never reaches the backend');
 const recovered=await run(2,(()=>{const again=autoJoin(one);return again.body;})());assert.equal(recovered.body[1],'authorization');assert.equal(recovered.body[4].enrollmentId,one.enrollment,'the same plan with a fresh ticket changes nothing');
 // 2. Refusals: an unknown or used ticket, a backend outage, a wrong owner proof (no backend call).
 const calls=backendCalls.length,unknown=await run(2,autoJoin(two,{issue:false}).body);
 assert.equal(unknown.status,400);assert.deepEqual(unknown.body[4],{code:'JOIN_TICKET_INVALID'});assert.equal(backendCalls.length,calls+1);
 assert.deepEqual((await run(2,autoJoin(two,{issue:false,ticketId:first.ticketId}).body)).body[4],{code:'JOIN_TICKET_INVALID'},'a used ticket is refused');
 backendMode='down';const down=await run(2,autoJoin(two).body);assert.equal(down.status,400,'nothing ran: a definite refusal the Viewer can fall back from');assert.deepEqual(down.body[4],{code:'JOIN_TICKET_UNAVAILABLE'});backendMode='ok';
 const before=backendCalls.length,forged=await run(2,autoJoin(two,{ownerKey:keys().privateKey}).body);
 assert.deepEqual(forged.body[4],{code:'INVALID_OWNER_PROOF'});assert.equal(backendCalls.length,before,'a forged owner proof never reaches the backend');
 // 3. The admin reads the notice and undoes the join; auto-join is suspended and no ticket is spent on it.
 const notices=(await run(2,envelope(2,'join-notices',[cid],admin.op.privateKey,admin.enrollment))).body[4];
 assert.equal(notices.autoJoin,'on');assert.equal(notices.notices[0].enrollmentId,one.enrollment);assert.equal(notices.notices[0].revocable,true);
 const revoked=(await run(2,envelope(2,'join-revoke',[cid,one.enrollment],admin.bio.privateKey,admin.enrollment))).body;
 assert.equal(revoked[1],'join-revoked');assert.equal(revoked[4].autoJoin,'suspended');
 const suspendedCalls=backendCalls.length,suspended=await run(2,autoJoin(two).body);
 assert.deepEqual(suspended.body[4],{code:'AUTO_JOIN_SUSPENDED'});assert.equal(backendCalls.length,suspendedCalls);
 assert.equal(pushes.length,1,'only the one join was announced');
 console.log('PASS: actual workerd/SQLite auto-join consumes one backend ticket with the publishable key only, announces a generic push to admins, answers replays from receipts, refuses unknown/forged/unavailable tickets, and suspends after an undo; no live networking');
}finally{await service?.dispose();await rm(temp,{recursive:true,force:true});}
