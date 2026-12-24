import {expect,test} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CommunityReceiveAuthorization,RECEIVE_PROTOCOL_1_RETRY_MS} from '../src/communityReceiveAuthorization';
import {ComputerUseRecovery} from '../src/computerUseRecovery';
import {ComputerUseRuntime,computerUseRemoteSettingsFile} from '../src/computerUseRuntime';
const id='11111111-1111-4111-8111-111111111111',blocked='22222222-2222-4222-8222-222222222222';
/**
 * A fake audited Main link in front of Control. `control: 2` is a Control that answers receive protocol 2 when asked (and the
 * exact protocol 1 shape otherwise); `control: 1` is an older Control that refuses the version field undispatched.
 * `rebind()` is this Mac registering again: the stored policy keeps its old binding, its allowance and its blocks.
 */
function fixture(options:{control?:1|2;refreshAuthority?:()=>Promise<void>;edit?:(r:Record<string,any>)=>Record<string,any>}={}){
  const control=options.control??2;let revision=1,allowRemote=true,clock=1700000000000,state='pending',valid=true,bound=true,blockedDevices:string[]=[];const calls:Record<string,unknown>[]=[];
  const link={verifiedMain:true,request:async(v:Record<string,unknown>)=>{calls.push(v);
    if(v.operation==='community-receive-status'){
      if(control===1&&'receiveProtocolVersion'in v)return{success:false,code:'invalid-request',notDispatched:true,halted:false};
      const body:Record<string,any>={success:true,halted:false,receiveProtocolVersion:1,configured:true,authorized:valid&&bound,communityId:valid?id:null,profileId:valid?id:null,deviceId:valid?id:null,issuerRevision:valid?1:null,expiresAt:clock+5000,
        policy:{revision,allowRemote,blockedDevices:[...blockedDevices],blockedConnections:[]},restorationRequiresAuthentication:true};
      const answer=control===2&&v.receiveProtocolVersion===2?{...body,receiveProtocolVersion:2,rebindable:valid&&!bound}:body;
      return options.edit?options.edit(answer):answer;
    }
    if(v.operation==='community-receive-restrict'){allowRemote=false;revision++;return{success:true,halted:false,restricted:true,revision};}
    if(v.operation==='community-receive-review')return{success:true,halted:false,reviewId:v.requestId,state};
    if(v.operation==='community-receive-review-status')return{success:true,halted:false,reviewId:v.reviewId,state};
    throw Error('unexpected');}};
  return{link,calls,auth:new CommunityReceiveAuthorization(link,()=>clock,options.refreshAuthority),advance:(ms=6000)=>clock+=ms,
    // Control's approval: the person's prompt succeeded and Control committed the change on the current binding.
    approve:()=>{state='approved';allowRemote=true;bound=true;revision++;},rollback:()=>revision=1,invalidate:()=>valid=false,
    rebind:()=>bound=false,block:(device:string)=>{blockedDevices.push(device);revision++;},get revision(){return revision;}};
}
const statusVersions=(calls:Record<string,unknown>[])=>calls.filter(c=>c.operation==='community-receive-status').map(c=>c.receiveProtocolVersion??1);
test('native common enrollment bootstraps without another authentication and every refresh checks the audited Main',async()=>{const f=fixture();expect((await f.auth.refresh(false)).authorized).toBe(true);expect(f.calls.map(c=>c.operation)).toEqual(['community-receive-status']);expect(f.calls[0]).toEqual({operation:'community-receive-status',legacyRestricted:false,receiveProtocolVersion:2});f.advance();expect(f.auth.current()).toBe(null);f.link.verifiedMain=false;await expect(f.auth.refresh(false)).rejects.toThrow('Main');});
test('off is durable native policy; a JS restoration request is pending until a current native revision proves the human management result',async()=>{const f=fixture();await f.auth.refresh(false);expect((await f.auth.restrict({allowRemote:false})).policy.allowRemote).toBe(false);const review=await f.auth.review({allowRemote:true},true);expect(review?.state).toBe('pending');expect(f.auth.current()?.policy.allowRemote).toBe(false);await expect(f.auth.review({allowRemote:true},true)).rejects.toThrow('이미');f.approve();expect((await f.auth.refresh(true)).policy.allowRemote).toBe(true);expect(f.auth.reviewState()?.state).toBe('approved');f.rollback();await expect(f.auth.refresh(false)).rejects.toThrow('Native');expect(f.auth.current()).toBe(null);});
test('a narrow or revoked common certificate cannot start positive restoration',async()=>{const f=fixture();f.invalidate();await expect(f.auth.review({allowRemote:true},false)).rejects.toThrow('공통 등록');expect(f.calls.some(c=>c.operation==='community-receive-review')).toBe(false);});

// S2 (2026-11-14): after this Mac registers again, the stored policy names the old registration. Before protocol 2 the
// main app refused the review, so receiving could never be turned back on.
test('after this Mac registers again the person reaches the one Control approval; nothing turns on by itself and every block stays',async()=>{
  let refreshes=0;const f=fixture({refreshAuthority:async()=>{refreshes++;}});
  f.block(blocked);expect((await f.auth.refresh(false)).authorized).toBe(true);
  f.rebind();
  const stale=await f.auth.refresh(false);
  expect([stale.authorized,stale.rebindable,stale.policy.blockedDevices]).toEqual([false,true,[blocked]]);
  // A renewed lease cannot undo a new registration, so a rebindable answer is not refreshed again.
  expect(refreshes).toBe(0);
  const review=await f.auth.review({allowRemote:true},false);
  expect(review?.state).toBe('pending');
  expect(f.calls.filter(c=>c.operation==='community-receive-review')).toEqual([{operation:'community-receive-review',requestId:review!.id,expectedRevision:f.revision,change:{allowRemote:true}}]);
  // Until the person approves in Control, the new registration stays without any allowance.
  f.advance();const waiting=await f.auth.refresh(false);
  expect([waiting.authorized,waiting.rebindable]).toEqual([false,true]);
  await expect(f.auth.review({allowRemote:true},false)).rejects.toThrow('이미');
  f.approve();f.advance();const current=await f.auth.refresh(false);
  expect([current.authorized,current.rebindable,current.policy.allowRemote,current.policy.blockedDevices]).toEqual([true,false,true,[blocked]]);
  expect(f.auth.reviewState()?.state).toBe('approved');
});
test('an older Control keeps receive protocol 1: one undispatched refusal, then its exact shape, and the new field is asked again after a minute',async()=>{
  const f=fixture({control:1});
  const first=await f.auth.refresh(false);
  expect([first.authorized,first.rebindable]).toEqual([true,false]);
  expect(statusVersions(f.calls)).toEqual([2,1]);
  f.advance(1000);await f.auth.refresh(false);
  expect(statusVersions(f.calls)).toEqual([2,1,1]);
  f.advance(RECEIVE_PROTOCOL_1_RETRY_MS);await f.auth.refresh(false);
  expect(statusVersions(f.calls)).toEqual([2,1,1,2,1]);
  // Protocol 1 has no rebind signal; a changed registration is not guessed, so the review stays out of reach there.
  f.rebind();f.advance(1000);
  expect((await f.auth.refresh(false)).rebindable).toBe(false);
  await expect(f.auth.review({allowRemote:true},false)).rejects.toThrow('공통 등록');
  expect(f.calls.some(c=>c.operation==='community-receive-review')).toBe(false);
});
test('the reader takes exactly receive protocol 1 or 2 and a rebind only with a stored policy for another registration',async()=>{
  const edits:[string,(r:Record<string,any>)=>Record<string,any>][]=[
    ['protocol 1 with the new field',r=>({...r,receiveProtocolVersion:1})],
    ['protocol 2 without it',({rebindable:_,...r})=>r],
    ['a rebind flag that is not a boolean',r=>({...r,rebindable:'yes'})],
    ['an unknown protocol',r=>({...r,receiveProtocolVersion:3})],
    ['current and rebindable at once',r=>({...r,authorized:true,rebindable:true})],
    ['a rebind without a stored policy',r=>({...r,authorized:false,rebindable:true,policy:{...r.policy,revision:0}})],
    ['a rebind without a current lease',r=>({...r,authorized:false,rebindable:true,communityId:null})],
    ['a rebind outside a community',r=>({...r,authorized:false,rebindable:true,configured:false})],
  ];
  const outcomes:string[]=[];
  for(const[name,edit]of edits){
    const f=fixture({edit});let outcome='accepted';
    try{await f.auth.refresh(false);}catch(error){outcome=(error as Error).message.includes('Native')?'refused':'other';}
    outcomes.push(`${name}: ${outcome}${f.auth.current()===null?'':' and kept'}`);
  }
  expect(outcomes).toEqual(edits.map(([name])=>`${name}: refused`));
  const plain=fixture({edit:({rebindable:_,...r})=>({...r,receiveProtocolVersion:1})});
  expect((await plain.auth.refresh(false)).rebindable).toBe(false);
});

function receivingRuntime(){
  const folder=mkdtempSync(join(tmpdir(),'agentstoz-receive-')),now=()=>1700000000000;
  const remoteStore=computerUseRemoteSettingsFile(join(folder,'remote.json'));
  const instances:{recovery:ComputerUseRecovery;runtime:ComputerUseRuntime}[]=[];
  const peer={deviceId:blocked,instance:'1'.repeat(32),deviceName:'Test Mac'};
  const other={...peer,deviceId:id},session='2'.repeat(32);
  let revision=7,issuerRevision=1,allowRemote=true,state='pending',reviewId:string|undefined;
  let restrict=async()=>({success:false,notDispatched:true,code:'receive-store-unavailable'});
  function open(){
    const recovery=new ComputerUseRecovery(join(folder,'recovery.sqlite'));
    const auth=new CommunityReceiveAuthorization({verifiedMain:true,request:async request=>{
      const op=request.operation;
      if(op==='community-receive-restrict')return restrict();
      if(op==='community-receive-review'){
        if(request.expectedRevision!==revision)throw Error('stale review');
        reviewId=String(request.requestId);state='pending';
        return {success:true,halted:false,reviewId,state};
      }
      if(op==='community-receive-review-status')return {success:true,halted:false,reviewId,state};
      if(op==='community-receive-status')return {success:true,halted:false,receiveProtocolVersion:2,configured:true,authorized:true,rebindable:false,
        communityId:id,profileId:id,deviceId:id,issuerRevision,expiresAt:now()+5000,
        policy:{revision,allowRemote,blockedDevices:[],blockedConnections:[]},restorationRequiresAuthentication:true};
      throw Error('unexpected native receive operation');
    }},now);
    const runtime=new ComputerUseRuntime({available:false,request:async()=>({success:false}),dispose(){}},recovery,
      {now,acceptRemote:true,remoteSettings:remoteStore,receiveAuthorization:auth});
    instances.push({recovery,runtime});
    return runtime;
  }
  return {open,peer,other,session,
    seedLegacyBlocks:()=>remoteStore.write({schemaVersion:1,allowRemote:true,noticeShown:true,changedAt:now(),
      blockedDevices:[{deviceId:peer.deviceId,name:peer.deviceName,since:now()}],
      blockedConnections:[{deviceId:peer.deviceId,instance:peer.instance,until:now()+5000}]}),
    setRestrict:(call:typeof restrict)=>{restrict=call;},
    approve:(changedIssuer=false)=>{state='approved';revision++;if(changedIssuer)issuerRevision++;},
    nativeOff:()=>{allowRemote=false;},
    close(){for(const {runtime,recovery} of instances){runtime.dispose();recovery.close();}rmSync(folder,{recursive:true,force:true});}};
}

test('failed native block holds before the reply and survives a sidecar restart; Native denial remains authoritative',async()=>{
  const f=receivingRuntime(),first=f.open();
  let reject!:()=>void;
  f.setRestrict(()=>new Promise(resolve=>{reject=()=>resolve({success:false,notDispatched:true,code:'receive-store-unavailable'});}));
  try{
    const pending=first.manage({operation:'scope-remote-set',block:{deviceId:f.peer.deviceId}});
    const outcome=pending.catch(error=>error);
    expect(await first.remoteAdmission(f.peer)).toBe('REMOTE_DEVICE_BLOCKED');
    reject();expect((await outcome).message).toContain('Control에서 제한을 저장했는지는 확인하지 못했습니다');first.dispose();
    const restarted=f.open();
    expect(await restarted.remoteAdmission(f.peer)).toBe('REMOTE_DEVICE_BLOCKED');
    expect(await restarted.remoteAdmission(f.other)).toBeNull();
    await expect(restarted.remote(f.session,f.peer,{operation:'heartbeat'})).rejects.toMatchObject({code:'REMOTE_DEVICE_BLOCKED'});
    expect(await restarted.manage({operation:'status'})).toMatchObject({remote:{blockedDevices:[{deviceId:f.peer.deviceId}]}});
    f.nativeOff();expect(await restarted.remoteAdmission(f.other)).toBe('REMOTE_BLOCKED_BY_PERSON');
  }finally{f.close();}
});

test('failed native Off survives restart and needs a fresh matching Native approval to clear it',async()=>{
  const f=receivingRuntime(),first=f.open();
  try{
    await expect(first.manage({operation:'scope-remote-set',allowRemote:false})).rejects.toThrow('확인하지 못했습니다');
    first.dispose();const reopened=f.open();
    expect(await reopened.remoteAdmission(f.peer)).toBe('REMOTE_BLOCKED_BY_PERSON');
    expect(await reopened.manage({operation:'scope-remote-set',allowRemote:true})).toMatchObject({restorationPending:true});
    expect(await reopened.remoteAdmission(f.peer)).toBe('REMOTE_BLOCKED_BY_PERSON');
    f.approve(true);
    expect(await reopened.remoteAdmission(f.peer)).toBe('REMOTE_BLOCKED_BY_PERSON');
    expect(await reopened.manage({operation:'status'})).toMatchObject({remote:{receptionReview:{state:'unknown'}}});
    expect(await reopened.manage({operation:'scope-remote-set',allowRemote:true})).toMatchObject({restorationPending:true});
    f.approve();
    expect(await reopened.remoteAdmission(f.peer)).toBeNull();
    expect(await f.open().remoteAdmission(f.peer)).toBeNull();
  }finally{f.close();}
});

test('an earlier approved unblock cannot erase a newer matching block from another runtime',async()=>{
  const f=receivingRuntime(),first=f.open(),second=f.open(),block={operation:'scope-remote-set',block:{deviceId:f.peer.deviceId}};
  try{
    await expect(first.manage(block)).rejects.toThrow('확인하지 못했습니다');
    expect(await first.manage({operation:'scope-remote-set',unblock:{deviceId:f.peer.deviceId}})).toMatchObject({restorationPending:true});
    f.approve();
    await expect(second.manage(block)).rejects.toThrow('확인하지 못했습니다');
    expect(await first.remoteAdmission(f.peer)).toBe('REMOTE_DEVICE_BLOCKED');
    expect(await second.remoteAdmission(f.peer)).toBe('REMOTE_DEVICE_BLOCKED');
    expect(await first.manage({operation:'status'})).toMatchObject({remote:{receptionReview:{state:'unknown'}}});
  }finally{f.close();}
});

test('authenticated unblock also clears both migrated legacy restrictions without reopening other settings',async()=>{
  const f=receivingRuntime();
  try{
    f.seedLegacyBlocks();const first=f.open();
    expect(await first.remoteAdmission(f.peer)).toBe('REMOTE_DEVICE_BLOCKED');
    expect(await first.manage({operation:'scope-remote-set',unblock:{deviceId:f.peer.deviceId}})).toMatchObject({restorationPending:true});
    f.approve();
    expect(await first.remoteAdmission(f.peer)).toBeNull();
    expect(await f.open().manage({operation:'status'})).toMatchObject({remote:{blockedDevices:[],blockedConnections:[],noticeShown:true}});
  }finally{f.close();}
});
