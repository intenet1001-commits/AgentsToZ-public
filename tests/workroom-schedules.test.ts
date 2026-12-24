import {afterEach,expect,test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {mkdtempSync,rmSync,readFileSync,symlinkSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkroomScheduleStore} from '../src/workroomScheduleStore';
import {WorkroomScheduleHost,scheduleRemoteOriginController,screenScheduleGrantRefresh,type ScheduleSnapshot,type WorkroomScheduleAdapter} from '../src/workroomScheduleHost';
import {parseWorkroomScheduleRequest,type WorkroomSchedule,type WorkroomScheduleRemoteOrigin} from '../src/workroomScheduleProtocol';
import {handleWorkroomSchedules} from '../src/workroomScheduleApi';
const cleanup:(()=>void)[]=[];afterEach(()=>{for(const fn of cleanup.splice(0))fn();});
function fixture(remoteGrantActive?:(origin:WorkroomScheduleRemoteOrigin)=>boolean){
  const root=mkdtempSync(join(tmpdir(),'workroom-schedules-'));chmodSync(root,0o700);cleanup.push(()=>rmSync(root,{recursive:true,force:true}));
  let key:Buffer|null=null,now=1_800_000_000_000,enabled=true;
  const keys={read:async()=>key?Buffer.from(key):null,create:async()=>Buffer.from(key=Buffer.alloc(32,17))};
  const store=new WorkroomScheduleStore(root,keys);cleanup.push(()=>store.dispose());
  let snapshot:ScheduleSnapshot={binding:{sessionId:'session_original',targetId:'target_original',agent:'codex',model:'gpt-test',accountId:'host-default',identity:'a'.repeat(64),bypass:false},inputRevision:2,outputCursor:3,ready:true,canStartNew:true,reason:'입력 대기'};
  const writes:string[]=[],gates:boolean[]=[];let fail=false,finish:'submitted'|'completed'|'unknown'|'failed'='submitted',during:(()=>Promise<void>)|undefined;
  const adapter:WorkroomScheduleAdapter={inspect:async()=>structuredClone(snapshot),captureRestore:async()=>({commit(){},cancel(){}}),dispatch:async(s,r,_snapshot,active)=>{if(during)await during();gates.push(active());if(!active())throw Error('revoked');writes.push(s.prompt);if(fail)throw Error('lost ACK');return {state:'submitted',sessionId:r.sessionId,inputRevision:3};},reconcile:async()=>finish};
  const options={enabled:()=>enabled,now:()=>now,remoteGrantActive},host=new WorkroomScheduleHost(store,adapter,options);
  const create=async(extra:Record<string,unknown>={})=>{const response=await host.manage({operation:'create',id:crypto.randomUUID(),sessionId:snapshot.binding.sessionId,title:'정기 검사',prompt:'이 프로젝트의 상태를 확인하고 보고해 줘.',mode:'continue',nextAt:now,intervalMs:300000,expiresAt:now+86400_000,maxRuns:20,consent:true,...extra});return (response as {schedule:WorkroomSchedule}).schedule;};
  return {root,store,host,adapter,options,keys,writes,gates,create,time:(ms:number)=>{now+=ms;},now:()=>now,enabled:(v:boolean)=>{enabled=v;},change:(v:Partial<ScheduleSnapshot>)=>{snapshot={...snapshot,...v};},fail:()=>{fail=true;},finish:(v:typeof finish)=>{finish=v;},during:(v:typeof during)=>{during=v;}};
}
test('explicit consent, closed operation set, bounded cadence and fixed lifetime are required',()=>{
  const now=1_800_000_000_000,body={operation:'create',id:'schedule_one',sessionId:'session_original',title:'이름',prompt:'상태 확인',mode:'continue',nextAt:now,intervalMs:300000,expiresAt:now+86400000,maxRuns:20,consent:true} as const;
  expect(parseWorkroomScheduleRequest(body,now)).toEqual(body);
  for(const extra of [{consent:false},{intervalMs:1000},{expiresAt:now+31*86400000},{maxRuns:0},{prompt:'/approve all'},{command:'shell'},{nextAt:NaN},{mode:'infer-agent'}])expect(()=>parseWorkroomScheduleRequest({...body,...extra},now)).toThrow();
});
test('read-only management does not initialize keys or the schedule database',async()=>{
  const f=fixture();const view=await f.host.manage({operation:'list',sessionId:'session_original'});
  expect(view).toMatchObject({success:true,schedules:[],runs:[]});expect(()=>readFileSync(f.store.file)).toThrow();
});
test('concurrent first saves keep both schedules readable and runnable after restart',async()=>{
  const f=fixture(),ready=Promise.withResolvers<void>();
  let reads=0,key:Buffer|null=null;
  const keys={
    read:async()=>{
      const result=key&&Buffer.from(key);
      if(++reads===2)ready.resolve();
      await ready.promise;
      return result;
    },
    create:async()=>Buffer.from(key??=Buffer.alloc(32,17)),
  };
  const connect=()=>{
    const store=new WorkroomScheduleStore(f.root,keys);
    const host=new WorkroomScheduleHost(store,f.adapter,f.options);
    cleanup.push(()=>host.dispose());
    return {store,host};
  };
  const first=connect(),second=connect(),now=f.now();
  const request={operation:'create',sessionId:'session_original',mode:'continue',intervalMs:0,
    expiresAt:now+600_000,maxRuns:1,consent:true,title:'예약'};
  await Promise.all([
    first.host.manage({...request,id:'first_schedule',prompt:'첫 예약',nextAt:now+60_000}),
    second.host.manage({...request,id:'second_schedule',prompt:'두 번째 예약',nextAt:now+120_000}),
  ]);
  first.host.dispose();second.host.dispose();
  const restarted=connect();
  expect((await restarted.store.list()).map(({id})=>id)).toEqual(['first_schedule','second_schedule']);
  f.time(59_999);await restarted.host.tick();expect(f.writes).toEqual([]);
  f.time(1);await restarted.host.tick();expect(f.writes).toEqual(['첫 예약']);
  f.finish('completed');f.time(60_000);await restarted.host.tick();
  expect(f.writes).toEqual(['첫 예약','두 번째 예약']);
});
test('a store with duplicate verifiers can reopen its schedules only when every verifier matches',async()=>{
  const f=fixture(),saved=await f.create(),reopened=new WorkroomScheduleStore(f.root,f.keys);
  cleanup.push(()=>reopened.dispose());
  const db=new Database(f.store.file);
  try{
    db.exec('INSERT INTO schedule_key SELECT verifier FROM schedule_key');
    expect(await reopened.get(saved.id)).toEqual(saved);
    expect(db.query('SELECT COUNT(*) AS count FROM schedule_key').get()).toEqual({count:1});
    db.query('INSERT INTO schedule_key VALUES(?)').run('f'.repeat(64));
    await expect(reopened.get(saved.id)).rejects.toThrow('암호화 키');
    expect(db.query('SELECT COUNT(*) AS count FROM schedule_key').get()).toEqual({count:2});
  }finally{db.close();}
});
test('editing keeps the original conversation and counters, rejects stale writes, and dispatches the new work only when due',async()=>{
  const f=fixture(),s=await f.create(),now=f.now();
  const edit={operation:'edit',sessionId:s.binding.sessionId,id:s.id,expectedRevision:s.revision,title:'오전 확인',prompt:'새 상태를 알려 줘.',
    nextAt:now+300000,intervalMs:300000,maxRuns:5,expiresAt:now+86400000,consent:true};
  for(const extra of [{sessionId:'different_session'},{consent:false},{mode:'new-conversation'},{autoRestore:true},{expectedRevision:0},{prompt:'/whatever'}])
    await expect(f.host.manage({...edit,...extra})).rejects.toThrow();
  const saved=await f.host.manage(edit);
  expect(saved).toMatchObject({schedule:{title:edit.title,prompt:edit.prompt,binding:s.binding,state:'active',runCount:0,revision:2,consentRevision:2}});
  await expect(f.host.manage(edit)).rejects.toThrow('변경');
  const secondStore=new WorkroomScheduleStore(f.root,f.keys),second=new WorkroomScheduleHost(secondStore,f.adapter,f.options);
  try{
    await second.tick();expect(f.writes).toEqual([]);
    f.time(300000);await second.tick();expect(f.writes).toEqual([edit.prompt]);
    const current=(await secondStore.get(s.id))!;
    await expect(second.manage({...edit,expectedRevision:current.revision,nextAt:f.now()})).rejects.toThrow('이미 실행');
    f.change({binding:{...s.binding,accountId:'different-account'}});
    await expect(second.manage({...edit,expectedRevision:current.revision,nextAt:f.now()+60000})).rejects.toThrow('변경');
  }finally{second.dispose();}
});
test('removal fences pending dispatch, preserves its unknown receipt and permits review without restoring the schedule',async()=>{
  const f=fixture(),s=await f.create(),manual={operation:'run-now',id:s.id,expectedRevision:s.revision,requestId:'manual_request_123'};
  const remove={operation:'remove',sessionId:s.binding.sessionId,id:s.id,expectedRevision:s.revision,confirmed:true};
  await expect(f.host.manage({...remove,sessionId:'different_session'})).rejects.toThrow();
  await expect(f.host.manage({...remove,confirmed:false})).rejects.toThrow();
  f.during(async()=>{
    await expect(f.host.manage(remove)).rejects.toThrow('변경');
    const current=(await f.store.get(s.id))!;
    await f.host.manage({...remove,expectedRevision:current.revision});
  });
  const first=await f.host.manage(manual);expect(first).toMatchObject({run:{state:'unknown'}});
  expect(f.writes).toEqual([]);expect(await f.store.list()).toEqual([]);
  const second=new WorkroomScheduleHost(new WorkroomScheduleStore(f.root,f.keys),f.adapter,f.options);
  try{
    await second.manage(remove);
    await second.tick();
    const view=await second.manage({operation:'list',sessionId:s.binding.sessionId});
    expect(view).toMatchObject({schedules:[],runs:[{scheduleId:s.id,state:'unknown'}]});
    expect(await second.manage({operation:'list',sessionId:'different_session'})).toMatchObject({schedules:[],runs:[]});
    expect(await second.manage(manual)).toEqual(first);
    await expect(f.create({id:s.id})).rejects.toThrow('제거');
    const receipt=(await f.store.runs(s.id))[0]!;
    await second.manage({operation:'review',runId:receipt.id,confirmed:true});
    await expect(second.manage({operation:'resume',id:s.id,expectedRevision:2,consent:true})).rejects.toThrow();
    expect((await f.store.runs(s.id))[0]?.state).toBe('reviewed');expect(f.writes).toEqual([]);
  }finally{second.dispose();}
});
function remoteFixture(){
  let revision=1,paired=true,connected=true;
  const bindingId=Buffer.from(JSON.stringify(['fixture-host','fixture-controller'])).toString('base64url');
  const targetId='target_original';
  const f=fixture(origin=>paired&&origin.targetId===targetId&&origin.bindingId===bindingId&&origin.grantRevision===revision);
  const context=()=>({targetId,bindingId,grantRevision:revision,active:()=>connected});
  const request={operation:'create',id:'remote_schedule_01',sessionId:'session_original',title:'휴대폰 예약',prompt:'예약 상태를 알려 줘.',mode:'continue',
    nextAt:f.now(),intervalMs:300000,expiresAt:f.now()+86400000,maxRuns:2,consent:true} as const;
  const edit={operation:'edit',id:request.id,sessionId:request.sessionId,title:'수정한 예약',prompt:'다음 보고를 준비해 줘.',
    nextAt:f.now()+300000,intervalMs:300000,expiresAt:request.expiresAt,maxRuns:2,consent:true,expectedRevision:1};
  const remove={operation:'remove',id:request.id,sessionId:request.sessionId,expectedRevision:1,confirmed:true};
  return {f,request,edit,remove,context,setConnected:(v:boolean)=>{connected=v;},revoke:()=>{paired=false;},rotate:()=>{revision++;}};
}
test('a paired controller manages only its own same-project schedules, including idempotent creation and deletion',async()=>{
  const {f,request,edit,remove,context}=remoteFixture();
  const local=await f.create(),list={operation:'list',sessionId:request.sessionId};
  expect(await f.host.manage(list,context())).toMatchObject({schedules:[],runs:[],snapshot:null});
  for(const extra of [{mode:'new-conversation'},{autoRestore:true},{remoteOrigin:context()}])
    await expect(f.host.manage({...request,...extra},context())).rejects.toThrow();
  await expect(f.host.manage({...request,id:local.id},context())).rejects.toThrow();
  const saved=await f.host.manage(request,context());
  expect(saved).toMatchObject({schedule:{id:request.id,remoteOrigin:{bindingId:context().bindingId,targetId:context().targetId,grantRevision:1}}});
  expect(await f.host.manage(request,context())).toEqual(saved);
  expect(await f.host.manage(list,context())).toMatchObject({schedules:[{id:request.id}],runs:[]});
  await expect(f.host.manage({...edit,id:local.id},context())).rejects.toThrow();
  await expect(f.host.manage({...remove,id:local.id},context())).rejects.toThrow();
  for(const operation of ['pause','resume','stop','review','run-now'])
    await expect(f.host.manage({operation,id:request.id,expectedRevision:1},context())).rejects.toThrow();
  expect(await f.host.manage(edit,context())).toMatchObject({schedule:{revision:2}});
  await expect(f.host.manage(edit,context())).rejects.toThrow('변경');
  await f.host.manage({...remove,expectedRevision:2},context());await f.host.manage({...remove,expectedRevision:2},context());
  expect(await f.host.manage(list,context())).toMatchObject({schedules:[],runs:[]});
  await expect(f.host.manage(request,context())).rejects.toThrow('제거');
  expect((await f.store.get(local.id))?.remoteOrigin).toBeUndefined();
});
test('pairing, project, grant revision and original session must match even on retries or after restoring a backup of the schedule store',async()=>{
  const {f,request,edit,remove,context,rotate}=remoteFixture(),a=context();
  await f.host.manage(request,a);
  const restarted=new WorkroomScheduleHost(new WorkroomScheduleStore(f.root,f.keys),f.adapter,f.options);cleanup.push(()=>restarted.dispose());
  // Both contexts are currently authorized here; one cannot inspect, change or remove the other's rows.
  const other=new WorkroomScheduleHost(new WorkroomScheduleStore(f.root,f.keys),f.adapter,{...f.options,remoteGrantActive:()=>true});cleanup.push(()=>other.dispose());
  const list={operation:'list',sessionId:request.sessionId};
  for(const wrong of [{...a,bindingId:'other-controller'},{...a,grantRevision:2}]){
    expect(await other.manage(list,wrong)).toMatchObject({schedules:[],runs:[]});
    for(const r of [request,edit,remove])await expect(other.manage(r,wrong)).rejects.toThrow();
  }
  expect(await other.manage(list,{...a,targetId:'other-project'})).toMatchObject({remoteEligible:false,schedules:[],runs:[]});
  for(const r of [request,edit,remove])await expect(other.manage(r,{...a,targetId:'other-project'})).rejects.toThrow();
  expect((await f.store.get(request.id))?.revision).toBe(1);expect(f.writes).toEqual([]);
  await expect(other.manage({...request,sessionId:'another_session'},a)).rejects.toThrow();
  const row=(await f.store.get(request.id))!;
  f.change({binding:{...row.binding,bypass:true}});
  expect(await other.manage(list,a)).toMatchObject({remoteEligible:false});
  await expect(other.manage({...request,id:'other_clean_id'},a)).rejects.toThrow();
  f.change({binding:row.binding});
  rotate();
  await expect(restarted.manage(request,a)).rejects.toThrow('권한');
  expect(await restarted.manage(list,context())).toMatchObject({schedules:[]});
  await restarted.tick();expect(f.writes).toEqual([]);expect(await f.store.runs()).toEqual([]);
  expect((await f.store.get(request.id))?.state).toBe('needs-human');
  // A fresh grant also cannot acknowledge the old grant's deletion tombstone.
  await f.host.manage({...remove,expectedRevision:(await f.store.get(request.id))!.revision});
  await expect(restarted.manage(remove,context())).rejects.toThrow();
});
test('a disconnected terminal keeps its owner-scoped history and can be removed even after restart',async()=>{
  const {f,request,context}=remoteFixture(),c=context(),list={operation:'list',sessionId:request.sessionId};
  const local=await f.create();f.finish('completed');
  await f.host.manage({operation:'run-now',id:local.id,expectedRevision:1,requestId:'local_run_01'});
  await f.host.tick();
  expect(await f.host.manage(list,c)).toMatchObject({remoteEligible:true,schedules:[],runs:[]});
  await f.host.manage(request,c);await f.host.tick();expect(f.writes).toContain(request.prompt);
  await f.host.tick();
  const original=(await f.store.get(request.id))!;
  f.adapter.inspect=async()=>{throw Error('terminal ended');};
  const copy=new WorkroomScheduleHost(new WorkroomScheduleStore(f.root,f.keys),f.adapter,{...f.options,remoteGrantActive:()=>true});cleanup.push(()=>copy.dispose());
  const expected={remoteEligible:false,schedules:[{id:request.id}],runs:[{scheduleId:request.id,state:'completed'}]};
  expect(await copy.manage(list,c)).toMatchObject(expected);
  await expect(copy.manage({...request,id:'closed_session_test'},c)).rejects.toThrow();
  const remove={operation:'remove',id:request.id,sessionId:request.sessionId,expectedRevision:original.revision,confirmed:true};
  await copy.manage(remove,c);await copy.manage(remove,c);
  expect(await copy.manage(list,c)).toMatchObject({...expected,schedules:[]});
  const afterRemove=new WorkroomScheduleHost(new WorkroomScheduleStore(f.root,f.keys),f.adapter,{...f.options,remoteGrantActive:()=>true});cleanup.push(()=>afterRemove.dispose());
  const previousWrites=[...f.writes];
  await afterRemove.tick();
  expect(await afterRemove.manage(list,c)).toMatchObject({...expected,schedules:[]});
  expect(f.writes).toEqual(previousWrites);
  for(const foreign of [{...c,bindingId:'foreign'},{...c,grantRevision:2},{...c,targetId:'other_project'}]){
    expect(await copy.manage(list,foreign)).toMatchObject({remoteEligible:false,schedules:[],runs:[]});
    await expect(copy.manage(remove,foreign)).rejects.toThrow();
  }
  expect(await copy.manage({...list,sessionId:'unrelated_session'},c)).toMatchObject({schedules:[],runs:[]});
});
test('a creation replay cannot report success for a schedule removed during its session inspection',async()=>{
  const {f,request,context,remove}=remoteFixture();await f.host.manage(request,context());
  const inspect=f.adapter.inspect;
  f.adapter.inspect=async id=>{
    const snapshot=await inspect(id);
    await f.host.manage(remove,context());
    return snapshot;
  };
  await expect(f.host.manage(request,context())).rejects.toThrow();
  expect(await f.store.list()).toEqual([]);await f.host.tick();expect(f.writes).toEqual([]);
});
test('changing the target, provider identity, bypass mode or terminal before a due remote task produces no input',async()=>{
  for(const changes of [{targetId:'other_target'},{identity:'b'.repeat(64)},{bypass:true},{sessionId:'different_session'}]){
    const {f,request,context}=remoteFixture();await f.host.manage(request,context());
    const s=(await f.store.get(request.id))!;f.change({binding:{...s.binding,...changes}});
    await f.host.tick();expect(f.writes).toEqual([]);expect(await f.store.runs()).toEqual([]);
    expect((await f.store.get(request.id))?.state).toBe('needs-human');
  }
});
test('a due remote task survives a host restart and disconnection while the same saved grant is valid',async()=>{
  const {f,request,context,setConnected}=remoteFixture();await f.host.manage(request,context());
  setConnected(false);
  await expect(f.host.manage({operation:'list',sessionId:request.sessionId},context())).rejects.toThrow('권한');
  const copy=new WorkroomScheduleHost(new WorkroomScheduleStore(f.root,f.keys),f.adapter,f.options);cleanup.push(()=>copy.dispose());
  await copy.tick();expect(f.writes).toEqual([request.prompt]);expect((await f.store.runs(request.id))[0]?.state).toBe('submitted');
});
test('revoked or unavailable grant stores at restart stop remote schedules without dispatch or claims; local schedules still run',async()=>{
  for(const unavailable of [false,true]){
    const {f,context,request,revoke}=remoteFixture();await f.host.manage(request,context());
    if(!unavailable)revoke();
    const copy=new WorkroomScheduleHost(new WorkroomScheduleStore(f.root,f.keys),f.adapter,{...f.options,remoteGrantActive:unavailable?undefined:f.options.remoteGrantActive});cleanup.push(()=>copy.dispose());
    await copy.tick();expect(f.writes).toEqual([]);expect(await f.store.runs()).toEqual([]);
    const local=await f.create();await copy.tick();expect(f.writes).toEqual([local.prompt]);
  }
});
test('revocation at storage admission or at the final synchronous PTY write prevents that effect',async()=>{
  const a=remoteFixture(),makeKey=a.f.keys.create;
  a.f.keys.create=async()=>{a.revoke();return makeKey();};
  await expect(a.f.host.manage(a.request,a.context())).rejects.toThrow('권한');
  expect(await a.f.store.list()).toEqual([]);
  const b=remoteFixture();await b.f.host.manage(b.request,b.context());
  b.f.adapter.dispatch=async(_schedule,run,_snapshot,active,gate)=>{
    expect(active()).toBe(true);b.revoke();
    gate(()=>b.f.writes.push('unexpected'));
    return {state:'submitted',sessionId:run.sessionId,inputRevision:3};
  };
  await b.f.host.tick();expect(b.f.writes).toEqual([]);expect((await b.f.store.runs(b.request.id))[0]?.state).toBe('unknown');
});
test('a remote edit before the first native write cancels the old attempt and only the revised schedule fires after restart',async()=>{
  const {f,request,edit,context}=remoteFixture();await f.host.manage(request,context());
  f.adapter.dispatch=async(_schedule,run,_snapshot,active,gate)=>{
    expect(active()).toBe(true);
    await expect(f.host.manage(edit,context())).rejects.toThrow('변경');
    const current=(await f.store.get(request.id))!;
    await f.host.manage({...edit,expectedRevision:current.revision},context());
    gate(()=>f.writes.push('unexpected'));
    return {state:'submitted',sessionId:run.sessionId,inputRevision:3};
  };
  await f.host.tick();expect(f.writes).toEqual([]);
  expect((await f.store.runs(request.id))[0]?.state).toBe('failed');
  expect(await f.store.get(request.id)).toMatchObject({state:'active',nextAt:edit.nextAt,prompt:edit.prompt});
  f.host.dispose();
  f.adapter.dispatch=async(schedule,run,_snapshot,_active,gate)=>{
    gate(()=>f.writes.push(schedule.prompt));
    return {state:'submitted',sessionId:run.sessionId,inputRevision:3};
  };
  const restarted=new WorkroomScheduleHost(new WorkroomScheduleStore(f.root,f.keys),f.adapter,f.options);
  cleanup.push(()=>restarted.dispose());
  f.time(299_999);await restarted.tick();expect(f.writes).toEqual([]);
  f.time(1);await restarted.tick();await restarted.tick();
  expect(f.writes).toEqual([edit.prompt]);
  expect((await restarted.manage({operation:'list',sessionId:request.sessionId},context())).runs).toMatchObject([
    {state:'submitted'},{state:'failed'},
  ]);
});
test('an edit after a native effect starts keeps the old outcome unknown and holds the new schedule after restart',async()=>{
  const {f,request,edit,context}=remoteFixture();
  await f.host.manage(request,context());
  f.adapter.dispatch=async(schedule,run,_snapshot,_active,gate)=>{
    gate(()=>f.writes.push(schedule.prompt));
    const current=(await f.store.get(request.id))!;
    await f.host.manage({...edit,expectedRevision:current.revision},context());
    gate(()=>f.writes.push('submit'));
    return {state:'submitted',sessionId:run.sessionId,inputRevision:3};
  };
  await f.host.tick();
  expect(await f.store.get(request.id)).toMatchObject({state:'needs-human',nextAt:edit.nextAt});
  expect((await f.store.runs(request.id))[0]?.state).toBe('unknown');
  f.host.dispose();
  const restarted=new WorkroomScheduleHost(new WorkroomScheduleStore(f.root,f.keys),f.adapter,f.options);
  cleanup.push(()=>restarted.dispose());
  f.time(300_000);await restarted.tick();
  expect(f.writes).toEqual([request.prompt]);
  expect((await restarted.manage({operation:'list',sessionId:request.sessionId},context())).runs).toMatchObject([{state:'unknown'}]);
});
test('due dispatch is encrypted, coalesced after sleep, and reported submitted until actual completion',async()=>{
  const f=fixture(),s=await f.create();expect(readFileSync(f.store.file).includes(Buffer.from(s.prompt))).toBe(false);
  f.time(5*3600000);await f.host.tick();expect(f.writes).toEqual([s.prompt]);
  expect((await f.store.runs(s.id))[0]?.state).toBe('submitted');expect((await f.store.get(s.id))?.nextAt).toBe(f.now()+300000);
  await f.host.tick();expect(f.writes).toHaveLength(1);f.finish('completed');await f.host.tick();expect((await f.store.runs(s.id))[0]?.state).toBe('completed');
});
test('busy composer, approval and changed binding defer without claiming or writing',async()=>{
  const f=fixture(),s=await f.create();f.change({ready:false,reason:'승인 대기'});await f.host.tick();expect(f.writes).toHaveLength(0);expect(await f.store.runs()).toEqual([]);expect((await f.store.get(s.id))?.reason).toContain('승인');
  f.time(60001);f.change({ready:true,binding:{sessionId:'session_original',targetId:'target_original',agent:'codex',model:'changed',accountId:'host-default',identity:'b'.repeat(64),bypass:false}});await f.host.tick();expect((await f.store.get(s.id))?.state).toBe('needs-human');expect(f.writes).toHaveLength(0);
});
test('two independent hosts and manual/timer race share one durable claim',async()=>{
  const f=fixture(),s=await f.create(),otherStore=new WorkroomScheduleStore(f.root,f.keys),other=new WorkroomScheduleHost(otherStore,f.adapter,f.options);cleanup.push(()=>other.dispose());
  await Promise.all([f.host.tick(),other.manage({operation:'run-now',id:s.id,expectedRevision:s.revision,requestId:'manual_run_01'})]);
  expect(f.writes).toHaveLength(1);expect((await f.store.runs()).filter(r=>r.state==='submitted')).toHaveLength(1);
});
test('only the owner observes a live submitted PTY; a missing owner becomes unknown after its lease expires',async()=>{
  const f=fixture(),s=await f.create(),otherStore=new WorkroomScheduleStore(f.root,f.keys);let foreignReads=0;
  const other=new WorkroomScheduleHost(otherStore,{...f.adapter,reconcile:async()=>{foreignReads++;return 'unknown';}},f.options);cleanup.push(()=>other.dispose());
  await f.host.tick();expect((await f.store.runs(s.id))[0]?.state).toBe('submitted');
  f.time(30000);await other.tick();expect(foreignReads).toBe(0);expect((await f.store.runs(s.id))[0]?.state).toBe('submitted');
  await f.host.tick();f.time(30001);await other.tick();expect(foreignReads).toBe(0);expect((await f.store.runs(s.id))[0]?.state).toBe('submitted');
  f.host.dispose();f.time(60001);await other.tick();expect(foreignReads).toBe(0);expect((await otherStore.runs(s.id))[0]?.state).toBe('unknown');
  expect((await otherStore.get(s.id))?.state).toBe('needs-human');expect(f.writes).toHaveLength(1);
});
test('legacy submitted runs wait for their grace period and are then preserved as unknown',async()=>{
  const f=fixture(),s=await f.create(),claim=(await f.store.claim(s,f.now()))!;await f.store.settle(claim.run.id,'submitted','legacy',f.now());
  await f.host.tick();expect((await f.store.runs())[0]?.state).toBe('submitted');
  f.time(60001);await f.host.tick();expect((await f.store.runs())[0]?.state).toBe('unknown');expect((await f.store.get(s.id))?.state).toBe('needs-human');expect(f.writes).toHaveLength(0);
});
test('a separate Bun process cannot observe another live owner, and recovers an expired owner conservatively',async()=>{
  const f=fixture(),s=await f.create();await f.host.tick();
  const script=`import {WorkroomScheduleStore} from ${JSON.stringify(join(import.meta.dir,'../src/workroomScheduleStore.ts'))};import {WorkroomScheduleHost} from ${JSON.stringify(join(import.meta.dir,'../src/workroomScheduleHost.ts'))};const now=Number(process.argv[3]),store=new WorkroomScheduleStore(process.argv[1],{read:async()=>Buffer.alloc(32,17),create:async()=>{throw Error('not allowed')}});let observed=0;const host=new WorkroomScheduleHost(store,{inspect:async()=>{throw Error('no local session')},dispatch:async()=>{throw Error('not allowed')},reconcile:async()=>{observed++;return 'unknown'}},{enabled:()=>true,now:()=>now});await host.tick();console.log(JSON.stringify({state:(await store.runs(process.argv[2]))[0].state,observed}));host.dispose();`;
  const run=async(now:number)=>{const child=Bun.spawn([process.execPath,'-e',script,f.root,s.id,String(now)],{stdout:'pipe',stderr:'pipe'});const exit=await child.exited,text=await new Response(child.stdout).text(),stderr=await new Response(child.stderr).text();expect({exit,stderr}).toEqual({exit:0,stderr:''});return JSON.parse(text);};
  expect(await run(f.now()+30000)).toEqual({state:'submitted',observed:0});
  expect(await run(f.now()+60001)).toEqual({state:'unknown',observed:0});expect((await f.store.get(s.id))?.state).toBe('needs-human');expect(f.writes).toHaveLength(1);
});
test('two schedules for one conversation share a lease while another conversation is not starved',async()=>{
  const f=fixture();await f.create();const second=await f.create({id:'schedule_second'});await f.host.tick();await f.host.tick();expect(f.writes).toHaveLength(1);expect((await f.store.get(second.id))?.retryAt).toBeGreaterThan(f.now());
});
test('pause then resume during dispatch invalidates the original consent generation',async()=>{
  const f=fixture(),s=await f.create();f.during(async()=>{
    const current=(await f.store.get(s.id))!;await f.host.manage({operation:'pause',id:s.id,expectedRevision:current.revision});
    const paused=(await f.store.get(s.id))!;await f.host.manage({operation:'resume',id:s.id,expectedRevision:paused.revision,consent:true});
  });
  await f.host.tick();expect(f.gates).toEqual([false]);expect(f.writes).toHaveLength(0);expect((await f.store.runs())[0]?.state).toBe('unknown');
});
test('lost ACK blocks new IDs and requires review plus separate re-enable; no automatic replay',async()=>{
  const f=fixture(),s=await f.create();f.fail();await f.host.tick();const run=(await f.store.runs())[0]!;
  expect(run.state).toBe('unknown');expect((await f.store.get(s.id))?.state).toBe('needs-human');
  const restarted=new WorkroomScheduleHost(new WorkroomScheduleStore(f.root,f.keys),f.adapter,f.options);cleanup.push(()=>restarted.dispose());
  f.time(3600000);await restarted.tick();expect(f.writes).toHaveLength(1);
  await restarted.manage({operation:'review',runId:run.id,confirmed:true});await restarted.tick();expect(f.writes).toHaveLength(1);expect((await f.store.get(s.id))?.state).toBe('needs-human');
});
test('original Run now ID reads its old result even after the schedule revision changed',async()=>{
  const f=fixture(),s=await f.create();const request={operation:'run-now',id:s.id,expectedRevision:s.revision,requestId:'manual_repeat_1'};
  await f.host.manage(request);await f.host.manage(request);expect(f.writes).toHaveLength(1);
});
test('manual receipt lookup never dispatches and survives removal and host restart for the original session',async()=>{
  const f=fixture(),s=await f.create();
  const original={id:s.id,sessionId:s.binding.sessionId,requestId:'manual_receipt_1'};
  const status={operation:'run-status',...original};
  expect(await f.host.manage(status)).toEqual({success:true,run:null});
  expect(f.writes).toEqual([]);
  await f.host.manage({operation:'run-now',id:s.id,expectedRevision:s.revision,requestId:original.requestId});
  expect(f.writes).toHaveLength(1);
  const saved=await f.store.get(s.id);
  await f.host.manage({operation:'remove',id:s.id,sessionId:original.sessionId,expectedRevision:saved!.revision,confirmed:true});
  const restarted=new WorkroomScheduleHost(new WorkroomScheduleStore(f.root,f.keys),f.adapter,f.options);
  try{
    expect(await restarted.manage(status)).toMatchObject({run:{scheduleId:s.id,state:'submitted'}});
    for(const mismatched of [{sessionId:'unrelated_session'},{requestId:'manual_receipt_2'},{id:'unrelated_schedule'}])
      expect(await restarted.manage({...status,...mismatched})).toEqual({success:true,run:null});
    expect(f.writes).toHaveLength(1);
  }finally{restarted.dispose();}
});
test('a lost creation reply reads the original schedule after its initial time passed and never enables it again',async()=>{
  const f=fixture(),body={operation:'create',id:'creation_repeat_01',sessionId:'session_original',title:'확인',prompt:'현재 상태 확인',mode:'continue',nextAt:f.now(),intervalMs:300000,expiresAt:f.now()+86400000,maxRuns:3,consent:true};
  await f.host.manage(body);await f.host.manage({operation:'pause',id:body.id,expectedRevision:1});f.time(3600000);
  expect(await f.host.manage({...body})).toMatchObject({schedule:{id:body.id,state:'paused',revision:2}});expect(f.writes).toHaveLength(0);
  await expect(f.host.manage({...body,prompt:'바꾼 작업'})).rejects.toThrow('같은 예약');
});
test('separate Bun host processes cannot both claim the same due occurrence',async()=>{
  const f=fixture(),s=await f.create();
  const script=`import {WorkroomScheduleStore} from ${JSON.stringify(join(import.meta.dir,'../src/workroomScheduleStore.ts'))};const s=new WorkroomScheduleStore(process.argv[1],{read:async()=>Buffer.alloc(32,17),create:async()=>{throw Error('not allowed')}});const row=await s.get(process.argv[2]);const result=await s.claim(row,Number(process.argv[3]));console.log(result?.claimed===true?'claimed':'not-claimed');s.dispose();`;
  const children=[0,1].map(()=>Bun.spawn([process.execPath,'-e',script,f.root,s.id,String(f.now())],{stdout:'pipe',stderr:'pipe'}));
  const replies=await Promise.all(children.map(async p=>({exit:await p.exited,text:await new Response(p.stdout).text(),stderr:await new Response(p.stderr).text()})));
  expect(replies.map(r=>({exit:r.exit,stderr:r.stderr}))).toEqual([{exit:0,stderr:''},{exit:0,stderr:''}]);expect(replies.filter(r=>r.text.trim()==='claimed')).toHaveLength(1);expect(await f.store.runs(s.id)).toHaveLength(1);
});
test('expiry, maximum count, rolling budget and a disabled host never dispatch beyond consent',async()=>{
  const f=fixture(),s=await f.create({maxRuns:1});await f.host.tick();f.finish('completed');f.time(3600000);await f.host.tick();expect(f.writes).toHaveLength(1);expect((await f.store.get(s.id))?.state).toBe('finished');
  const g=fixture();await g.create();g.time(2*86400000);await g.host.tick();expect(g.writes).toHaveLength(0);
  const h=fixture();await h.create();h.enabled(false);await h.host.tick();expect(h.writes).toHaveLength(0);
  const rolling=fixture(),limited=await rolling.create();rolling.finish('completed');
  for(let n=0;n<9;n++){await rolling.host.tick();rolling.time(300001);}
  expect(rolling.writes).toHaveLength(8);expect((await rolling.store.get(limited.id))?.state).toBe('needs-human');
});
test('admission before dispatch survives an owner crash and becomes unknown without a new write',async()=>{
  const f=fixture(),s=await f.create();await f.store.claim(s,f.now());f.time(60001);f.finish('unknown');await f.host.tick();
  expect((await f.store.runs())[0]?.state).toBe('unknown');expect(f.writes).toHaveLength(0);expect((await f.store.get(s.id))?.state).toBe('needs-human');
});
test('a completed conversation is restored only after its durable claim and remains bound to the original lease',async()=>{
  const f=fixture();let restored=false,restoreCount=0;
  f.change({canRestore:true});const original=await f.adapter.inspect('session_original');
  f.adapter.inspectBound=async(_schedule,id)=>id==='session_restored'&&restored?{...original,binding:{...original.binding,sessionId:id}}:null;
  f.adapter.inspectRestore=async()=>({proof:'verified-original-conversation'});
  f.adapter.restore=async(_schedule,run,proof,active)=>{
    expect(proof.proof).toBe('verified-original-conversation');expect(active()).toBe(true);
    expect((await f.store.runs())[0]?.id).toBe(run.id);restoreCount++;restored=true;
    return {...original,binding:{...original.binding,sessionId:'session_restored'}};
  };
  const s=await f.create({autoRestore:true});
  await f.host.tick();
  expect(restoreCount).toBe(1);expect(f.writes).toHaveLength(1);
  expect((await f.store.get(s.id))?.currentSessionId).toBe('session_restored');
  const run=(await f.store.runs())[0]!;expect(run.leaseKey).toBe(Bun.CryptoHasher.hash('sha256',s.binding.sessionId,'hex'));
  f.finish('completed');f.time(300001);await f.host.tick();expect(f.writes).toHaveLength(2);expect(restoreCount).toBe(1);
  const current=(await f.store.get(s.id))!;
  const sessionId='session_restored';
  expect(await f.host.manage({operation:'list',sessionId})).toMatchObject({schedules:[{id:s.id}],runs:[{scheduleId:s.id},{scheduleId:s.id}]});
  await f.host.manage({operation:'remove',sessionId,id:s.id,expectedRevision:current.revision,confirmed:true});
  expect(await f.host.manage({operation:'list',sessionId})).toMatchObject({schedules:[],runs:[{scheduleId:s.id},{scheduleId:s.id}]});
  expect(await f.host.manage({operation:'list',sessionId:'session_original'})).toMatchObject({schedules:[],runs:[{scheduleId:s.id},{scheduleId:s.id}]});
});
test('missing proof or changed resumed identity never restores or submits',async()=>{
  const f=fixture();let restores=0;f.change({canRestore:true});
  f.adapter.inspectBound=async()=>null;f.adapter.inspectRestore=async()=>null;
  f.adapter.restore=async()=>{restores++;throw Error('unexpected');};
  const s=await f.create({autoRestore:true});
  await f.host.tick();expect(restores).toBe(0);expect(await f.store.runs()).toEqual([]);expect((await f.store.get(s.id))?.state).toBe('needs-human');
  const g=fixture();g.change({canRestore:true});const original=await g.adapter.inspect('session_original');
  g.adapter.inspectBound=async()=>null;g.adapter.inspectRestore=async()=>({proof:'verified'});
  g.adapter.restore=async()=>({...original,binding:{...original.binding,sessionId:'session_restored',model:'other-model'}});
  await g.create({autoRestore:true});
  await g.host.tick();expect(g.writes).toHaveLength(0);expect((await g.store.runs())[0]?.state).toBe('unknown');
});
test('unsafe existing resumed session cannot trigger another restore, and revoked consent prevents input',async()=>{
  const f=fixture();let restores=0;f.change({canRestore:true});
  f.adapter.inspectBound=async()=>{throw Error('사람이 입력했습니다.');};f.adapter.inspectRestore=async()=>({proof:'verified'});
  f.adapter.restore=async()=>{restores++;throw Error('unexpected');};
  const s=await f.create({autoRestore:true});
  await f.host.tick();expect(restores).toBe(0);expect(f.writes).toHaveLength(0);expect((await f.store.get(s.id))?.state).toBe('needs-human');
  const g=fixture();g.change({canRestore:true});const original=await g.adapter.inspect('session_original');
  g.adapter.inspectBound=async()=>null;g.adapter.inspectRestore=async()=>({proof:'verified'});
  let other:WorkroomSchedule;g.adapter.restore=async()=>{const current=(await g.store.get(other.id))!;await g.host.manage({operation:'pause',id:other.id,expectedRevision:current.revision});return {...original,binding:{...original.binding,sessionId:'session_restored'}};};
  other=await g.create({autoRestore:true});
  await g.host.tick();expect(g.writes).toHaveLength(0);expect((await g.store.runs())[0]?.state).toBe('unknown');expect((await g.store.get(other.id))?.currentSessionId).toBeUndefined();
});
test('unknown restoration after host restart never invokes restore again',async()=>{
  const f=fixture();let restores=0;f.change({canRestore:true});
  f.adapter.inspectBound=async()=>null;f.adapter.inspectRestore=async()=>({proof:'verified'});
  f.adapter.restore=async()=>{restores++;throw Error('restore result unavailable');};
  const s=await f.create({autoRestore:true});
  await f.host.tick();expect(restores).toBe(1);expect((await f.store.runs())[0]?.state).toBe('unknown');
  const restarted=new WorkroomScheduleHost(new WorkroomScheduleStore(f.root,f.keys),f.adapter,f.options);cleanup.push(()=>restarted.dispose());
  f.time(3600000);await restarted.tick();expect(restores).toBe(1);expect(f.writes).toHaveLength(0);expect((await f.store.get(s.id))?.state).toBe('needs-human');
});
test('two hosts racing the same missing terminal perform one restoration and one input',async()=>{
  const f=fixture();f.change({canRestore:true});const original=await f.adapter.inspect('session_original');let restores=0;
  f.adapter.inspectBound=async()=>null;f.adapter.inspectRestore=async()=>({proof:'verified'});
  f.adapter.restore=async()=>{restores++;await Promise.resolve();return {...original,binding:{...original.binding,sessionId:'session_restored'}};};
  const s=await f.create({autoRestore:true});const other=new WorkroomScheduleHost(new WorkroomScheduleStore(f.root,f.keys),f.adapter,f.options);cleanup.push(()=>other.dispose());
  await Promise.all([f.host.tick(),other.tick()]);expect(restores).toBe(1);expect(f.writes).toHaveLength(1);expect((await f.store.runs(s.id))).toHaveLength(1);
});
test('auto restore requires separate consent and creation-time completed-conversation proof',async()=>{
  const f=fixture();let restores=0;f.adapter.inspectBound=async()=>null;f.adapter.inspectRestore=async()=>({proof:'verified'});
  f.adapter.restore=async()=>{restores++;throw Error('unexpected');};
  await expect(f.create({autoRestore:true})).rejects.toThrow('증명하지 못해');
  const legacy=await f.create();await f.host.tick();expect(restores).toBe(0);expect((await f.store.get(legacy.id))?.state).toBe('needs-human');
  f.change({canRestore:true,ready:false});await expect(f.create({autoRestore:true})).rejects.toThrow('증명하지 못해');
  f.change({ready:true});await expect(f.create({autoRestore:true,mode:'new-conversation'})).rejects.toThrow('동의');
});
test('private route checks capability before body parsing and rejects arbitrary fields and query routes',async()=>{
  const f=fixture(),req=(url:string,body:unknown)=>new Request(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  expect((await handleWorkroomSchedules(req('http://localhost/api/agent-runtime/workroom-schedules',{}),f.host,false)).status).toBe(403);
  expect((await handleWorkroomSchedules(req('http://localhost/api/agent-runtime/workroom-schedules?x=1',{operation:'list',sessionId:'session_original'}),f.host,true)).status).toBe(400);
  expect((await handleWorkroomSchedules(req('http://localhost/api/agent-runtime/workroom-schedules',{operation:'list',sessionId:'session_original',shell:'x'}),f.host,true)).status).toBe(400);
  expect(f.writes).toHaveLength(0);
});
test('symlinked stores fail closed without touching their destination',async()=>{
  const f=fixture(),target=join(f.root,'untouched');await Bun.write(target,'keep');symlinkSync(target,f.store.file);
  await expect(f.store.list()).rejects.toThrow('접근 권한');expect(readFileSync(target,'utf8')).toBe('keep');
});

// Screen-registered Workroom (verify open item, 2026-12-07): a device's schedule was decided on the oracle's last poll, up to
// 20 s old. The host now asks its embedder to refresh the remote grant (the ≤5 s verdict rule the execution path uses) before
// a remote request and before a remote schedule runs — and a failed refresh still leaves the decision to the grant check.
test('a remote grant is refreshed before a remote request and before a remote schedule runs',async()=>{
  const {f,request,context}=remoteFixture();
  const order:string[]=[];let refreshes=0;
  const host=new WorkroomScheduleHost(new WorkroomScheduleStore(f.root,f.keys),f.adapter,{...f.options,
    refreshRemoteGrant:async()=>{refreshes++;order.push('refresh');},
    remoteGrantActive:origin=>{order.push('check');return f.options.remoteGrantActive?.(origin)===true;}});
  cleanup.push(()=>host.dispose());
  await host.manage(request,context());
  expect(order[0]).toBe('refresh');
  const before=refreshes;order.length=0;
  await host.tick();
  expect(refreshes).toBe(before+1);
  expect(order.indexOf('refresh')).toBeLessThan(order.indexOf('check'));
  expect(f.writes).toEqual([request.prompt]);
  // A local schedule never asks.
  const local=fixture(),seen:number[]=[];
  const plain=new WorkroomScheduleHost(local.store,local.adapter,{...local.options,refreshRemoteGrant:async()=>{seen.push(1);}});
  cleanup.push(()=>plain.dispose());
  await local.create();await plain.tick();
  expect(seen).toEqual([]);
  // A refresh that throws leaves the decision to the grant check.
  const failing=new WorkroomScheduleHost(new WorkroomScheduleStore(f.root,f.keys),f.adapter,{...f.options,refreshRemoteGrant:async()=>{throw Error('oracle');}});
  cleanup.push(()=>failing.dispose());
  await expect(failing.manage({operation:'list',sessionId:request.sessionId},context())).resolves.toMatchObject({success:true});
});

// Review minor after phone wave 2 (B5): every remote schedule — LAN and internet too — started a Screen oracle read before it
// ran or was managed. The host now hands the embedder the origin, and the embedder's refresh freshens only for a bindingId whose
// controller is a Screen-registered device (the rule remoteAutomationGrantActive decides by).
test('the host hands the remote origin to the refresh, on a request and before a run',async()=>{
  const {f,request,context}=remoteFixture();
  const seen:WorkroomScheduleRemoteOrigin[]=[];
  const host=new WorkroomScheduleHost(new WorkroomScheduleStore(f.root,f.keys),f.adapter,{...f.options,refreshRemoteGrant:async origin=>{seen.push(origin);}});
  cleanup.push(()=>host.dispose());
  await host.manage(request,context());
  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatchObject({targetId:context().targetId,bindingId:context().bindingId,grantRevision:context().grantRevision});
  await host.tick();
  expect(seen).toHaveLength(2);
  expect(seen[1]).toEqual({targetId:context().targetId,bindingId:context().bindingId,grantRevision:1});
});
test('only a Screen-registered origin freshens the oracle; LAN, internet and unreadable origins do not',async()=>{
  const bindingId=(ids:unknown)=>Buffer.from(JSON.stringify(ids)).toString('base64url');
  const origin=(id:string)=>({targetId:'target_original',bindingId:id,grantRevision:1});
  let freshens=0;
  const refresh=screenScheduleGrantRefresh(async()=>{freshens++;});
  expect(scheduleRemoteOriginController(origin(bindingId(['host_a','screen:device_1'])))).toEqual({hostId:'host_a',controllerId:'screen:device_1'});
  await refresh(origin(bindingId(['host_a','lan:controller_1'])));
  await refresh(origin(bindingId(['host_a','internet:controller_1'])));
  for(const junk of ['not-base64-json!',bindingId(['host_a']),bindingId(['host_a',7]),bindingId({hostId:'host_a',controllerId:'screen:device_1'}),bindingId(['host_a','screenx:device_1'])])
    await refresh(origin(junk));
  await refresh({targetId:'target_original',bindingId:42,grantRevision:1} as unknown as WorkroomScheduleRemoteOrigin);
  expect(freshens).toBe(0);
  await refresh(origin(bindingId(['host_a','screen:device_1'])));
  expect(freshens).toBe(1);
  // No Screen host on this Mac: nothing to freshen, and the grant check still decides.
  await expect(screenScheduleGrantRefresh(()=>undefined)(origin(bindingId(['host_a','screen:device_1'])))).resolves.toBeUndefined();
});

// Q7 (2026-12-12): a disabled 「예약 만들기」/「예약 켜기」 says why, condition by condition (src/WorkroomScheduleCard.tsx).
test('the schedule card names why it cannot create or turn on a schedule', async () => {
  const {scheduleCreateBlockedReason,scheduleSubmitBlockedReason}=await import('../src/WorkroomScheduleCard');
  const snapshot={binding:{sessionId:'s',targetId:'t',agent:'codex',model:'gpt-test',accountId:'host-default',identity:'a'.repeat(64),bypass:false},inputRevision:0,outputCursor:0,ready:true,canStartNew:true,canRestore:false,reason:''} as unknown as ScheduleSnapshot;
  expect(scheduleCreateBlockedReason(null,false)).toBe('예약 상태를 확인하는 중입니다.');
  expect(scheduleCreateBlockedReason(null,true)).toContain('「새로 고침」');
  expect(scheduleCreateBlockedReason({enabled:false,snapshot},false)).toBe('예약은 설치된 AgentsToZ 실행 호스트에서만 만들 수 있습니다.');
  expect(scheduleCreateBlockedReason({enabled:true,snapshot:null,problem:'워크룸 상태를 확인할 수 없습니다.'},false)).toBe('이 세션의 상태를 확인하지 못해 예약을 만들 수 없습니다.');
  expect(scheduleCreateBlockedReason({enabled:true,snapshot:null,problem:''},false)).toBe('이 세션에서는 예약을 만들 수 없습니다.');
  expect(scheduleCreateBlockedReason({enabled:true,snapshot},false)).toBe('');
  expect(scheduleSubmitBlockedReason('',true)).toContain('모델');
  expect(scheduleSubmitBlockedReason('gpt-test',false)).toBe('위 허용에 체크하면 켤 수 있습니다.');
  expect(scheduleSubmitBlockedReason('gpt-test',true)).toBe('');
});
