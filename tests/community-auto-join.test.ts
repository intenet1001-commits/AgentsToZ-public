import {describe,test,expect} from 'bun:test';
import {Database} from 'bun:sqlite';
import {randomBytes,randomUUID,generateKeyPairSync,sign} from 'node:crypto';
import {CommunityRegistry} from '../cloud/screen-community/src/registry';
import {CommunityAccessRegistry,type CommunityAutoJoinConfig,type CommunityJoinTicket} from '../cloud/screen-community/src/accessRegistry';
import {DurableRegistryStore} from '../cloud/screen-community/src/store';
import {consumeJoinTicket,supabaseBase} from '../cloud/screen-community/src/joinTicket';
import {REQUEST_DOMAIN,keyString,verifyEnvelope,seal,hash} from '../cloud/screen-community/src/protocol';
import {ACCESS_REQUEST_DOMAIN,AUTO_JOIN_DOMAIN,accessPlanBytes,autoJoinOwnerBytes,verifyAccessEnvelope,
  type AccessPlan,type AccessOperation,type AccessEnvelope} from '../cloud/screen-community/src/accessProtocol';

// Revision 6 of docs/design/community-desktop-trust-2026-11-03.md: a Mac with this backend's key joins by itself.
const key=()=>generateKeyPairSync('ec',{namedCurve:'prime256v1'});
type Keys=ReturnType<typeof key>;
interface Mac {host:Keys;bio:Keys;operation:Keys;control:Keys;device:string}
const mac=():Mac=>({host:key(),bio:key(),operation:key(),control:key(),device:randomUUID()});

function fixture(mode:'on'|'off'|'other'='on'){
  let now=1_800_000_000_000;
  const db=new Database(':memory:'),store=new DurableRegistryStore({sql:{exec:(sql:string,...args:unknown[])=>db.query(sql).all(...args as never[]) as never},
    transactionSync:<T>(body:()=>T)=>db.transaction(body)()});
  const issuer=key(),issuerPublic=keyString(issuer.publicKey),state=randomBytes(32),profile=randomUUID(),topic='com.example.fixture.mobile',admin=mac();
  const signature=(bytes:Buffer,signer:Keys['privateKey'],domain:Buffer)=>sign('sha256',Buffer.concat([domain,bytes]),{key:signer,dsaEncoding:'ieee-p1363'}).toString('base64url');
  const legacy=new CommunityRegistry(store,issuer.privateKey,state,()=>now,()=>true,[topic]);
  const boot=Buffer.from(JSON.stringify([1,'bootstrap',randomUUID(),now,randomBytes(32).toString('base64url'),null,[profile,admin.device,'3호',keyString(admin.host.publicKey),keyString(admin.bio.publicKey),'control','Fixture','mac']]));
  const booted=verifyEnvelope(legacy.handle({payload:boot.toString('base64url'),signature:signature(boot,admin.bio.privateKey,REQUEST_DOMAIN),hostSignature:signature(boot,admin.host.privateKey,REQUEST_DOMAIN)},'software').envelope,issuerPublic);
  const cid=booted[4] as string,adminId=booted[6] as string;
  let config:CommunityAutoJoinConfig|null=mode==='off'?null:{profileId:mode==='other'?randomUUID():profile,generation:'g1'};
  const service=()=>new CommunityAccessRegistry(store,issuer.privateKey,issuerPublic,state,()=>now,[topic],false,config);
  const request=(op:AccessOperation,args:unknown[],signer:Keys['privateKey'],actor:string|null,id=randomUUID(),nonce=randomBytes(32).toString('base64url')):AccessEnvelope=>{
    const bytes=Buffer.from(JSON.stringify([2,op,id,now,nonce,actor,args]));return {payload:bytes.toString('base64url'),signature:signature(bytes,signer,ACCESS_REQUEST_DOMAIN)};
  };
  const read=(response:{status:number;envelope:AccessEnvelope})=>{const fields=verifyAccessEnvelope(response.envelope,issuerPublic);return {status:response.status,envelope:response.envelope,kind:fields[1] as string,value:fields[4] as any};};
  const run=(envelope:AccessEnvelope,verified?:CommunityJoinTicket)=>read(service().handle(envelope,'software',verified));
  const plan=(m:Mac,overrides:Partial<AccessPlan>={}):AccessPlan=>({version:1,profileId:profile,deviceId:m.device,name:'Mac',kind:'desktop',hostKey:keyString(m.host.publicKey),
    biometricKey:keyString(m.bio.publicKey),operationKey:keyString(m.operation.publicKey),controlKey:keyString(m.control.publicKey),agentDeviceId:randomUUID(),
    capabilities:['screen.view','screen.control','screen.receive.view','screen.receive.control','agent.communicate','teams.run'],...overrides});
  /** The admin's own policy, through the ordinary approval path. */
  const adminPlan=plan(admin,{name:'3호'});
  const prepared=run(request('prepare',[adminPlan],admin.host.privateKey,null)).value;
  const review=run(request('review',[cid,prepared.planId],admin.host.privateKey,adminId)).value;
  expect(run(request('approve',[cid,prepared.planId,review.digest,review.challenge,review.revision],admin.bio.privateKey,adminId)).kind).toBe('authorization');
  /** The Viewer's request: outer host-key proof, the owner's Touch ID signature over the ticket, and the ticket the backend issued. */
  const autoJoin=(value:AccessPlan,m:Mac,options:{ticketId?:string;ownerKey?:Keys['privateKey'];hostKey?:Keys['privateKey']}={})=>{
    const id=randomUUID(),nonce=randomBytes(32).toString('base64url'),ticketId=options.ticketId??randomUUID(),digest=hash(accessPlanBytes(value));
    const owner=signature(autoJoinOwnerBytes(id,nonce,value.profileId,digest,ticketId),options.ownerKey??m.bio.privateKey,AUTO_JOIN_DOMAIN);
    return {envelope:request('auto-join',[value,ticketId,owner],options.hostKey??m.host.privateKey,null,id,nonce),ticket:{ticketId,profileId:value.profileId,digest}};
  };
  const members=()=>(store.get<any>(`community:${cid}`).memberIds as string[]).map(id=>store.get<any>(`member:${id}`));
  const subscribe=(id:string,token='ab'.repeat(32))=>store.put(`push:${id}`,seal({token,environment:'sandbox',topic},state,id));
  return {store,issuer,issuerPublic,profile,cid,admin,adminId,service,request,run,read,plan,autoJoin,members,subscribe,
    configure:(next:CommunityAutoJoinConfig|null)=>{config=next;},now:()=>now,advance:(ms:number)=>{now+=ms;}};
}
type Fixture=ReturnType<typeof fixture>;
function join(f:Fixture,m:Mac,overrides:Partial<AccessPlan>={}){
  const value=f.plan(m,overrides),{envelope,ticket}=f.autoJoin(value,m);
  const pre=f.service().autoJoinTicket(envelope);expect(pre).toEqual({ticket});
  return {value,envelope,ticket,result:f.run(envelope,ticket)};
}
const notices=(f:Fixture,actor:string,operation:Keys)=>f.run(f.request('join-notices',[f.cid],operation.privateKey,actor));

describe('a Mac with this backend joins the community by itself (Revision 6)',()=>{
  test('a verified ticket and the Mac\'s own owner proof admit the plan as a plain member, never an admin',()=>{
    const f=fixture(),one=mac(),{value,result}=join(f,one,{name:'1호'});
    expect(result.kind).toBe('authorization');
    expect(result.value).toMatchObject({deviceId:one.device,deviceKind:'desktop',name:'1호',capabilities:value.capabilities,hostPublicKey:value.hostKey,biometricPublicKey:value.biometricKey});
    const joined=f.members().find(m=>m.deviceId===one.device);expect(joined).toMatchObject({admin:false,platform:'mac',grant:'control',revokedAt:null});
    const list=notices(f,f.adminId,f.admin.operation);expect(list.kind).toBe('join-notices');
    expect(list.value).toMatchObject({communityId:f.cid,autoJoin:'on',notices:[{enrollmentId:joined.enrollmentId,name:'1호',change:'joined',removed:false,self:false,revocable:true}]});
  });
  test('the Worker gets a ticket to consume only for a request that can succeed, and a replay needs none',()=>{
    const f=fixture(),one=mac(),value=f.plan(one),{envelope,ticket}=f.autoJoin(value,one);
    expect(f.service().autoJoinTicket(f.request('prepare',[value],one.host.privateKey,null))).toEqual({ticket:null});
    expect(f.service().autoJoinTicket(envelope)).toEqual({ticket});
    const first=f.run(envelope,ticket);expect(first.kind).toBe('authorization');
    // The same signed request again: its receipt answers it, without the (already consumed) ticket.
    expect(f.service().autoJoinTicket(envelope)).toEqual({ticket:null});
    expect(f.run(envelope).envelope).toEqual(first.envelope);
    const wrongOwner=f.autoJoin(value,one,{ownerKey:key().privateKey}),pre=f.service().autoJoinTicket(wrongOwner.envelope);
    expect('envelope' in pre&&f.read(pre).value).toEqual({code:'INVALID_OWNER_PROOF'});
    const wrongHost=f.autoJoin(value,one,{hostKey:key().privateKey}),hostPre=f.service().autoJoinTicket(wrongHost.envelope);
    expect('envelope' in hostPre&&f.read(hostPre).value).toEqual({code:'INVALID_PROOF'});
    expect(f.read(f.service().refuse(f.autoJoin(f.plan(mac()),mac()).envelope,'JOIN_TICKET_INVALID'))).toMatchObject({status:400,kind:'error',value:{code:'JOIN_TICKET_INVALID'}});
  });
  test('without the consumed ticket, or with a ticket for another plan, nothing is admitted',()=>{
    const f=fixture(),one=mac(),value=f.plan(one);
    expect(f.run(f.autoJoin(value,one).envelope).value).toEqual({code:'JOIN_TICKET_INVALID'});
    const other=f.autoJoin(value,one);
    expect(f.run(other.envelope,{...other.ticket,digest:'0'.repeat(64)}).value).toEqual({code:'JOIN_TICKET_INVALID'});
    expect(f.run(other.envelope,{...other.ticket,ticketId:randomUUID()}).value).toEqual({code:'JOIN_TICKET_INVALID'});
    expect(f.members().some(m=>m.deviceId===one.device)).toBe(false);
  });
  test('phones, other profiles and a deployment without auto-join keep the approval path',()=>{
    const f=fixture(),one=mac();
    const phone=f.autoJoin(f.plan(one,{kind:'mobile',controlKey:null,agentDeviceId:null,capabilities:['screen.view','agent.communicate']}),one);
    expect(f.run(phone.envelope,phone.ticket).value).toEqual({code:'AUTO_JOIN_DESKTOP_ONLY'});
    const foreign=f.autoJoin(f.plan(one,{profileId:randomUUID()}),one);expect(f.run(foreign.envelope,foreign.ticket).value).toEqual({code:'OTHER_COMMUNITY'});
    for(const mode of ['off','other'] as const){
      const g=fixture(mode),two=mac(),attempt=g.autoJoin(g.plan(two),two);
      expect(g.run(attempt.envelope,attempt.ticket).value).toEqual({code:'AUTO_JOIN_OFF'});
      expect(notices(g,g.adminId,g.admin.operation).value.autoJoin).toBe('off');
    }
  });
  test('the same plan again with a fresh ticket changes nothing; a richer plan updates an existing member and keeps its role',()=>{
    const f=fixture(),one=mac(),first=join(f,one,{capabilities:['screen.view','screen.receive.view']});
    const revision=f.store.get<any>(`community:${f.cid}`).revision;
    const again=f.autoJoin(first.value,one);expect(f.run(again.envelope,again.ticket).value.revision).toBe(first.result.value.revision);
    expect(f.store.get<any>(`community:${f.cid}`).revision).toBe(revision);
    const updated=join(f,one,{capabilities:['screen.view','screen.control','screen.receive.view','screen.receive.control','agent.communicate','teams.run']});
    expect(updated.result.kind).toBe('authorization');expect(updated.result.value.capabilities).toContain('agent.communicate');
    expect(f.members().filter(m=>m.deviceId===one.device)).toHaveLength(1);
    // The admin's own Mac auto-joining a new plan stays an admin: nothing here can change a role.
    const own=f.autoJoin(f.plan(f.admin,{name:'3호',capabilities:['screen.view','screen.receive.view']}),f.admin);
    expect(f.run(own.envelope,own.ticket).kind).toBe('authorization');expect(f.members().find(m=>m.enrollmentId===f.adminId).admin).toBe(true);
    expect(notices(f,f.adminId,f.admin.operation).value.notices.map((n:any)=>n.change)).toEqual(['updated','updated','joined']);
  });
  test('a key or agent id another member uses is refused exactly as on the approval path',()=>{
    const f=fixture(),one=mac(),two=mac(),a=join(f,one);
    const stolen=f.autoJoin(f.plan(two,{operationKey:keyString(one.operation.publicKey)}),two);
    expect(f.run(stolen.envelope,stolen.ticket).value).toEqual({code:'KEY_CONFLICT'});
    const agent=f.autoJoin(f.plan(two,{agentDeviceId:a.value.agentDeviceId}),two);
    expect(f.run(agent.envelope,agent.ticket).value).toEqual({code:'AGENT_DEVICE_ID_CONFLICT'});
  });
  test('undoing a join removes that Mac and suspends auto-join until the deployment\'s generation changes',()=>{
    const f=fixture(),one=mac(),two=mac(),three=mac();
    const first=join(f,one,{name:'1호'});f.advance(1_000);const second=join(f,two,{name:'2호'});
    const enrollment=(m:Mac)=>f.members().find(x=>x.deviceId===m.device).enrollmentId as string;
    // An earlier member may remove a later one; a later one cannot remove it, nor the admin.
    expect(notices(f,enrollment(two),two.operation).value.notices.map((n:any)=>[n.name,n.revocable,n.self])).toEqual([['2호',false,true],['1호',false,false]]);
    expect(f.run(f.request('join-revoke',[f.cid,enrollment(one)],two.bio.privateKey,enrollment(two))).value).toEqual({code:'JOIN_NOT_REVOCABLE'});
    expect(f.run(f.request('join-revoke',[f.cid,f.adminId],two.bio.privateKey,enrollment(two))).value).toEqual({code:'JOIN_NOT_FOUND'});
    // Only the member's biometric key undoes a join; its operation key reads the notices only.
    expect(f.run(f.request('join-revoke',[f.cid,enrollment(two)],one.operation.privateKey,enrollment(one))).value).toEqual({code:'INVALID_PROOF'});
    const removedId=enrollment(two),removed=f.run(f.request('join-revoke',[f.cid,removedId],one.bio.privateKey,enrollment(one)));
    expect(removed).toMatchObject({kind:'join-revoked',value:{enrollmentId:removedId,autoJoin:'suspended'}});
    expect(f.run(f.request('authorization',[f.cid],two.operation.privateKey,removedId)).value).toEqual({code:'NOT_ENROLLED'});
    expect(notices(f,f.adminId,f.admin.operation).value).toMatchObject({autoJoin:'suspended',notices:[{name:'2호',removed:true,revocable:false},{name:'1호',removed:false,revocable:true}]});
    const blocked=f.autoJoin(f.plan(three),three);expect(f.run(blocked.envelope,blocked.ticket).value).toEqual({code:'AUTO_JOIN_SUSPENDED'});
    expect('envelope' in f.service().autoJoinTicket(blocked.envelope)).toBe(true);
    // A new generation turns it back on — but the removed Mac comes back only through approval.
    f.configure({profileId:f.profile,generation:'g2'});
    expect(join(f,three).result.kind).toBe('authorization');
    const back=f.autoJoin(second.value,two);expect(f.run(back.envelope,back.ticket).value).toEqual({code:'REGISTRATION_REVOKED'});
    expect(first.result.kind).toBe('authorization');
  });
  test('joins leave the notices after seven days and are bounded per hour',()=>{
    const f=fixture();join(f,mac());f.advance(7*86400_000+1);
    expect(notices(f,f.adminId,f.admin.operation).value.notices).toEqual([]);
    for(let i=0;i<10;i++)expect(join(f,mac()).result.kind).toBe('authorization');
    const extra=mac(),attempt=f.autoJoin(f.plan(extra),extra);expect(f.run(attempt.envelope,attempt.ticket).value).toEqual({code:'RATE_LIMITED'});
  });
  test('a lost auto-join answer is settled read-only: the joined plan comes back, an unsent one is proven absent after 60 s',()=>{
    const f=fixture(),one=mac(),two=mac(),idOf=(e:AccessEnvelope)=>JSON.parse(Buffer.from(e.payload,'base64url').toString('utf8'))[2] as string;
    // Admitted, but the answer never reached the Viewer: the read-only lookup returns that authorization.
    const joined=join(f,one,{name:'1호'});expect(joined.result.kind).toBe('authorization');
    const found=f.run(f.request('recover-registration',[joined.value,joined.envelope],one.host.privateKey,null));
    expect(found.kind).toBe('authorization');expect(found.value.enrollmentId).toBe(joined.result.value.enrollmentId);
    // Never delivered: while it could still arrive the lookup refuses to close the fence; after the window it proves absence.
    const lost=f.plan(two,{name:'2호'}),{envelope}=f.autoJoin(lost,two);
    expect(f.run(f.request('recover-registration',[lost,envelope],two.host.privateKey,null)).value).toEqual({code:'REQUEST_STILL_POSSIBLE'});
    f.advance(61_000);
    const absent=f.run(f.request('recover-registration',[lost,envelope],two.host.privateKey,null));
    expect(absent.kind).toBe('registration-absent');expect(absent.value.originalRequestId).toBe(idOf(envelope));
    // The original binds the exact plan: another plan cannot borrow it.
    expect(f.run(f.request('recover-registration',[f.plan(two,{name:'다른 이름'}),envelope],two.host.privateKey,null)).value).toEqual({code:'RECOVERY_BINDING_MISMATCH'});
    expect(f.members().some(m=>m.deviceId===two.device)).toBe(false);
  });
  test('admin phones get one advisory push per join, and none once that Mac is removed',()=>{
    const f=fixture();f.subscribe(f.adminId);
    expect(f.service().hasJoinNotifications()).toBe(false);
    const one=mac();join(f,one,{name:'1호'});
    expect(f.service().hasJoinNotifications()).toBe(true);
    const jobs=f.service().takeJoinNotifications();expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({recipientId:f.adminId,communityId:f.cid,topic:'com.example.fixture.mobile'});
    expect(f.service().takeJoinNotifications()).toEqual([]);expect(f.service().joinNotificationCurrent(jobs[0]!)).toBe(true);
    const removed=f.members().find(m=>m.deviceId===one.device).enrollmentId;
    f.run(f.request('join-revoke',[f.cid,removed],f.admin.bio.privateKey,f.adminId));
    expect(f.service().joinNotificationCurrent(jobs[0]!)).toBe(false);
  });
});

describe('the Worker\'s backend call consumes a ticket and nothing else',()=>{
  const ticket={ticketId:randomUUID(),profileId:randomUUID(),digest:'a'.repeat(64)},key='sb_publishable_fixtureKeyForTestsOnly';
  test('only a literal true from the consume RPC admits; the request carries the publishable key and the exact triple',async()=>{
    const seen:{input:string;init:RequestInit}[]=[];
    const answer=(body:string,status=200)=>async(input:string,init:RequestInit)=>{seen.push({input,init});return new Response(body,{status});};
    expect(await consumeJoinTicket(answer('true'),'https://ref.supabase.co',key,ticket)).toBe('consumed');
    expect(seen[0]!.input).toBe('https://ref.supabase.co/rest/v1/rpc/portmgr_consume_community_join_ticket');
    expect(seen[0]!.init.headers).toEqual({apikey:key,'content-type':'application/json',accept:'application/json'});
    expect(JSON.parse(String(seen[0]!.init.body))).toEqual({p_ticket:ticket.ticketId,p_profile:ticket.profileId,p_digest:ticket.digest});
    expect(seen[0]!.init.redirect).toBe('manual');
    expect(await consumeJoinTicket(answer('false'),'https://ref.supabase.co',key,ticket)).toBe('refused');
    for(const body of ['"true"','1','null','{"ok":true}','[true]','not json'])expect(await consumeJoinTicket(answer(body),'https://ref.supabase.co',key,ticket)).toBe('unavailable');
    expect(await consumeJoinTicket(answer('true',401),'https://ref.supabase.co',key,ticket)).toBe('unavailable');
    expect(await consumeJoinTicket(answer('true',302),'https://ref.supabase.co',key,ticket)).toBe('unavailable');
    expect(await consumeJoinTicket(async()=>{throw Error('offline');},'https://ref.supabase.co',key,ticket)).toBe('unavailable');
    const hung=(_input:string,init:RequestInit)=>new Promise<Response>((_,reject)=>init.signal!.addEventListener('abort',()=>reject(Error('aborted'))));
    expect(await consumeJoinTicket(hung,'https://ref.supabase.co',key,ticket,20)).toBe('unavailable');
  });
  test('a missing or unusual backend address or key turns the call off instead of guessing',async()=>{
    let called=0;const never=async()=>{called++;return new Response('true');};
    for(const url of [undefined,'','http://ref.supabase.co','https://ref.supabase.co/rest','https://u:p@ref.supabase.co','https://ref.supabase.co?x=1','not a url'])
      expect(await consumeJoinTicket(never,url,key,ticket)).toBe('unavailable');
    for(const bad of [undefined,'','short','has space in it and is long enough'])expect(await consumeJoinTicket(never,'https://ref.supabase.co',bad,ticket)).toBe('unavailable');
    expect(called).toBe(0);expect(supabaseBase('https://ref.supabase.co/')).toBe('https://ref.supabase.co');
  });
});
