import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,writeFileSync,rmSync,realpathSync,readFileSync,readdirSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {AiTerminalService} from '../src/aiTerminalService';
import {bindVoiceRuntime,voiceOutput,type VoiceRuntimeDependencies} from '../src/voiceRuntimeBinding';
import type {MobileAgentRow} from '../src/mobileAgents';
import {managedOrcaChats} from '../src/managedOrcaSessionDirectory';
import {OpsSentLedger} from '../src/opsSentLedger';
import {createOpsRequestDispatch} from '../src/opsRequestDispatch';
import {VoiceSessionHost,type VoiceAuthority} from '../src/voiceSessionHost';
const services:AiTerminalService[]=[],dirs:string[]=[];
let preparationRuns=0;
const preparations=new Set<Pick<ReturnType<typeof Bun.spawn>,'kill'|'exited'|'exitCode'>>();
afterEach(async()=>{await Promise.all([...preparations].map(async p=>{if(p.exitCode===null)p.kill('SIGKILL');await p.exited;}));preparations.clear();await Promise.all(services.splice(0).map(s=>s.shutdown()));dirs.splice(0).forEach(d=>rmSync(d,{recursive:true,force:true}));});
const requestId=()=>crypto.randomUUID();

// Normal OS assessment is fixture setup, not a provider readiness SLA. Every
// preparation in a test shares that test's existing total budget; none gets
// a fresh budget. READY, reply and semantic deadlines below stay unchanged.
function fixtureTest(name:string,run:(preparationDeadline:number)=>Promise<void>,timeout:number){
 test(name,()=>run(performance.now()+timeout),timeout);
}

fixtureTest('USE voice dispatch preserves authority and never falls back to a DEV terminal',async(preparationDeadline)=>{
 const f=await fixture(preparationDeadline,'codex'),calls:unknown[]=[];
 const b=await bindVoiceRuntime({...f.deps,serviceUse:async(id,request,owner,active)=>{
  expect(active()).toBe(true);calls.push({id,request,owner});return {state:'completed'};
 }},{kind:'ops'},f.authority);
 await expect(b.run('operate_product',{targetId:f.targetId,request:{operation:'status',serviceKey:'default'}},requestId())).rejects.toThrow('USE');
 expect(await b.run('resolve_target_alias',{alias:'@fixture USE/운영'},requestId())).toMatchObject({executionRole:'use'});
 expect(await b.run('operate_product',{targetId:f.targetId,request:{operation:'status',serviceKey:'default'}},requestId())).toEqual({state:'completed'});
 expect(calls).toHaveLength(1);
 await expect(b.run('start_workroom',{targetId:f.targetId,agent:'codex'},requestId())).rejects.toThrow('USE');
 await expect(b.run('connect_project_delegate',{targetId:f.targetId},requestId())).rejects.toThrow('USE');
 f.revoke();await expect(b.run('operate_product',{targetId:f.targetId,request:{operation:'status',serviceKey:'default'}},requestId())).rejects.toThrow();
 expect(calls).toHaveLength(1);
},15_000);

fixtureTest('a DEV voice draft cannot send after a USE role round trip',async(preparationDeadline)=>{
 const f=await fixture(preparationDeadline,'codex'),b=await bindVoiceRuntime(f.deps,{kind:'ops'},f.authority);
 const draft=await b.reviewWorkroom!(f.targetId,f.session.id);
 await b.run('resolve_target_alias',{alias:'fixture USE'},requestId());
 await expect(draft.send('stale developer write',requestId(),()=>true)).rejects.toThrow('역할');
 await expect(b.reviewWorkroom!(f.targetId,f.session.id)).rejects.toThrow('USE');
 await b.run('resolve_target_alias',{alias:'fixture DEV'},requestId());
 await expect(draft.send('still stale',requestId(),()=>true)).rejects.toThrow('역할');
 const fresh=await b.reviewWorkroom!(f.targetId,f.session.id);expect(fresh.targetId).toBe(f.targetId);
},15_000);

fixtureTest('a USE operation loses its live authority when voice switches execution roles',async(preparationDeadline)=>{
 const f=await fixture(preparationDeadline,'codex');let live:(()=>boolean)|undefined,finish!:()=>void;
 const pending=new Promise<void>(r=>{finish=r;});
 const b=await bindVoiceRuntime({...f.deps,serviceUse:async(_id,_request,_owner,active)=>{live=active;await pending;return {state:'unknown'};}},{kind:'ops'},f.authority);
 await b.run('resolve_target_alias',{alias:'fixture USE'},requestId());
 const running=b.run('operate_product',{targetId:f.targetId,request:{operation:'status',serviceKey:'default'}},requestId());
 for(let i=0;i<30&&!live;i++)await Bun.sleep(1);
 expect(live?.()).toBe(true);
 await b.run('resolve_target_alias',{alias:'fixture DEV'},requestId());expect(live?.()).toBe(false);
 finish();await expect(running).rejects.toThrow('역할');
},15_000);

fixtureTest('local voice delegates through the remote OPS protocol and an ordinary phone voice grant cannot enable it',async(preparationDeadline)=>{
  const f=await fixture(preparationDeadline,'codex'),endpointId=crypto.randomUUID(),calls:Record<string,unknown>[]=[];
  let state='running';
  const remoteOps={devices:async()=>({devices:[{endpointId,displayName:'2호'}]}),dispatch:async(body:Record<string,unknown>,active:()=>boolean)=>{
    if(!active())throw Error('revoked');calls.push(body);
    return {receipt:{version:'ops-request-v1',requestId:body.requestId,state,createdAt:0,updatedAt:1000,windowOpened:true,...(state==='completed'?{result:'실제 결과',evidence:'상대 기기 수행 근거'}:{})}};
  }};
  const binding=await bindVoiceRuntime({...f.deps,remoteOps},{kind:'ops'},f.authority);
  expect(binding.tools.some(t=>t.name==='prepare_remote_ops_instruction')).toBe(true);
  const review=await binding.reviewRemoteOps!(endpointId);expect(calls).toEqual([]);
  expect(review.remoteRequest?.endpointId).toBe(endpointId);
  await review.send('상태 확인',crypto.randomUUID(),()=>true);
  expect(calls[0]).toMatchObject({operation:'submit',endpointId,text:'상태 확인'});
  const id=calls[0]!.requestId;
  expect(await review.observe!()).toMatchObject({state:'running',completed:false,observationFinished:false});
  state='needs-attention';expect(await review.observe!()).toMatchObject({state:'needs-attention',completed:false,output:'상대 기기의 OPS에서 로그인·신뢰·승인 확인이 필요합니다.'});
  state='completed';expect(await review.observe!()).toMatchObject({state:'completed',completed:true,observationFinished:true,output:'실제 결과\n수행 근거: 상대 기기 수행 근거'});
  expect(calls.every(c=>c.requestId===id)).toBe(true);
  const phone=await bindVoiceRuntime({...f.deps,remoteOps},{kind:'ops'},{owner:'phone:fixture',active:()=>true,allowedTargets:new Set([f.targetId])});
  expect(phone.reviewRemoteOps).toBeUndefined();expect(phone.tools.some(t=>t.name==='list_ops_devices')).toBe(false);
  f.revoke();await expect(review.send('상태 확인',crypto.randomUUID(),()=>true)).rejects.toThrow();
},15_000);

fixtureTest('OPS identifies its own seat and scopes local Orca agents separately from peer devices',async(preparationDeadline)=>{
  const f=await fixture(preparationDeadline,'codex');
  const peerEndpoint=crypto.randomUUID();
  const agent:MobileAgentRow={ref:'ag_fixture',kind:'external',projectId:f.targetId,project:'fixture',agent:'claude',
    surface:'orca',state:'working',title:'Hands 개발',branch:null,ageSeconds:5,open:'window'};
  let readSeat=async():Promise<string|null>=>'1호';
  let peerReads=0;
  const agentReads:unknown[]=[];
  const deps:VoiceRuntimeDependencies={...f.deps,localDeviceSeat:()=>readSeat(),agents:()=>({
    list:async(_owner,grant,kind)=>{
      agentReads.push({projects:[...grant.keys()],kind});
      return {rows:[agent,{...agent,ref:'ag_hidden',projectId:'another_project'}]};
    },
    screen:async()=>{throw Error('Unexpected screen read');},open:async()=>{throw Error('Unexpected app open');},
  }),remoteOps:{devices:async()=>{
    peerReads++;
    return {inside:true,devices:[{endpointId:peerEndpoint,displayName:'3호',platform:'darwin'}]};
  },dispatch:async()=>{throw Error('Unexpected peer request');}}};
  const localMac={label:'이 Mac',seat:'1호',sessionLookup:'list_project_agents'};
  const binding=await bindVoiceRuntime(deps,{kind:'ops'},f.authority);
  expect(await binding.context!()).toMatchObject({localMac});
  expect(await binding.run('list_project_agents',{targetId:f.targetId,kind:'external'},requestId())).toMatchObject({
    localMac,agents:[{ref:agent.ref,agent:'claude',surface:'Orca',title:'Hands 개발'}],
  });
  expect(agentReads).toEqual([{projects:[f.targetId],kind:'external'}]);
  expect(peerReads).toBe(0);
  expect(await binding.run('list_ops_devices',{},requestId())).toEqual({inside:true,localMac,
    devices:[{endpointId:peerEndpoint,displayName:'3호',platform:'darwin',requestAvailability:'can-request'}]});
  expect((await binding.reviewRemoteOps!(peerEndpoint)).remoteRequest?.endpointId).toBe(peerEndpoint);

  const phone=await bindVoiceRuntime(deps,{kind:'ops'},{owner:'phone:fixture',active:()=>true,allowedTargets:new Set([f.targetId])});
  expect(phone.tools.some(tool=>tool.name==='list_ops_devices')).toBe(false);
  expect(phone.reviewRemoteOps).toBeUndefined();
  await expect(phone.run('list_project_agents',{targetId:'another_project',kind:'external'},requestId())).rejects.toThrow('허용된 프로젝트');

  readSeat=async()=>null;
  expect(await binding.context!()).toMatchObject({localMac:{...localMac,seat:null}});
  readSeat=async()=>{throw Error('seat unavailable');};
  expect(await binding.run('list_project_agents',{targetId:f.targetId,kind:'external'},requestId())).toMatchObject({
    localMac:{...localMac,seat:null},agents:[{ref:agent.ref}],
  });
  readSeat=async()=>{f.reattach();return '1호';};
  await expect(binding.run('list_ops_devices',{},requestId())).rejects.toThrow('OPS 연결이 변경');
},15_000);

fixtureTest('OPS lists structured local Orca Claude and Codex chats without native control references',async(preparationDeadline)=>{
  const f=await fixture(preparationDeadline,'codex');
  const observed=managedOrcaChats({
    agents:{ok:true,runtimeId:'local-runtime',result:{truncated:false,agents:[
      {kind:'chat',hostId:'local',worktreeId:'allowed',orcaSessionId:'chat-claude',agent:'claude',title:'Claude 프로젝트 작업',state:'running'},
      {kind:'chat',hostId:'local',worktreeId:'allowed',orcaSessionId:'chat-codex',agent:'codex',title:'Codex 프로젝트 작업',state:'idle'},
      {kind:'chat',hostId:'local',worktreeId:'allowed',orcaSessionId:'chat-other',agent:'other',title:'다른 AI'},
      {kind:'terminal',hostId:'local',worktreeId:'allowed',orcaSessionId:'term-codex',agent:'codex',title:'터미널'},
      {kind:'chat',hostId:'remote',worktreeId:'allowed',orcaSessionId:'peer-codex',agent:'codex',title:'다른 Mac'},
      {kind:'chat',hostId:'local',worktreeId:'blocked',orcaSessionId:'chat-blocked',agent:'codex',title:'미허용 프로젝트'},
    ]}},
    worktrees:{ok:true,runtimeId:'local-runtime',result:{truncated:false,worktrees:[
      {id:'allowed',hostId:'local',path:'/allowed'},{id:'blocked',hostId:'local',path:'/blocked'},
    ]}},
    targetForRoot:path=>path==='/allowed'?f.targetId:'another_project',title:title=>title,canFollowUp:true,
  });
  let inventory=async()=>observed;
  const deps:VoiceRuntimeDependencies={...f.deps,orcaChats:()=>inventory(),agents:()=>({
    list:async()=>({rows:[]}),
    open:async()=>{throw Error('Unexpected app open');},screen:async()=>{throw Error('Unexpected screen read');},
  })};
  const phone=await bindVoiceRuntime(deps,{kind:'ops'},{owner:'phone:fixture',active:()=>true,allowedTargets:new Set([f.targetId])});
  expect(await phone.run('list_project_agents',{kind:'external'},requestId())).toMatchObject({
    agents:[],orcaChatsPartial:false,orcaChats:[
      {targetId:f.targetId,project:'fixture',agent:'claude',title:'Claude 프로젝트 작업',activity:'working'},
      {targetId:f.targetId,project:'fixture',agent:'codex',title:'Codex 프로젝트 작업',activity:'idle'},
    ],
  });
  const list=await phone.run('list_project_agents',{kind:'external'},requestId());
  expect(JSON.stringify(list)).not.toMatch(/chat-claude|chat-codex|canFollowUp|"ref"|"open"|"route"/);
  for(const operation of ['read_project_agent_screen','open_project_agent'])
    await expect(phone.run(operation,{ref:'chat-codex'},requestId())).rejects.toThrow('다시 선택');

  inventory=async()=>{throw Error('Orca inventory unavailable');};
  expect(await phone.run('list_project_agents',{kind:'external'},requestId())).toMatchObject({agents:[],orcaChats:[],orcaChatsPartial:true});
  const local=await bindVoiceRuntime(deps,{kind:'ops'},f.authority);
  inventory=async()=>{f.revoke();return observed;};
  await expect(local.run('list_project_agents',{targetId:f.targetId,kind:'external'},requestId())).rejects.toThrow('음성 권한');
},15_000);

fixtureTest('voice refuses an unsupported OPS receiver before preparing a draft or sending',async(preparationDeadline)=>{
  const f=await fixture(preparationDeadline,'codex');
  const windowsId=crypto.randomUUID(),readyWindowsId=crypto.randomUUID(),linuxId=crypto.randomUUID(),macId=crypto.randomUUID(),unknownId=crypto.randomUUID();
  const calls:Record<string,unknown>[]=[];
  const remoteOps={devices:async()=>({inside:true,devices:[
    {endpointId:windowsId,displayName:'2호',platform:'win32'},
    {endpointId:readyWindowsId,displayName:'인증 Windows',platform:'win32',opsReceiveReady:true as const},
    {endpointId:linuxId,displayName:'Linux',platform:'linux'},
    {endpointId:macId,displayName:'3호',platform:'darwin'},
    {endpointId:unknownId,displayName:'OS 미확인',platform:null},
    {endpointId:crypto.randomUUID(),displayName:'프로젝트 전용',kind:'project' as const,platform:'darwin'},
  ]}),dispatch:async(body:Record<string,unknown>)=>{calls.push(body);return {};}};
  for(const authority of [f.authority,{owner:'phone:fixture',active:()=>true,
    allowedTargets:new Set([f.targetId]),remoteOpsAllowed:true}]){
    const binding=await bindVoiceRuntime({...f.deps,remoteOps},{kind:'ops'},authority);
    expect(await binding.run('list_ops_devices',{},crypto.randomUUID())).toEqual({inside:true,devices:[
      {endpointId:windowsId,displayName:'2호',platform:'win32',requestAvailability:'unsupported',reason:expect.stringContaining('Windows PC')},
      {endpointId:readyWindowsId,displayName:'인증 Windows',platform:'win32',requestAvailability:'can-request'},
      {endpointId:linuxId,displayName:'Linux',platform:'linux',requestAvailability:'unsupported',reason:expect.stringContaining('Linux 기기')},
      {endpointId:macId,displayName:'3호',platform:'darwin',requestAvailability:'can-request'},
      {endpointId:unknownId,displayName:'OS 미확인',platform:null,requestAvailability:'os-unconfirmed'},
    ]});
    await expect(binding.reviewRemoteOps!(windowsId)).rejects.toMatchObject({code:'OPS_REQUEST_RECEIVER_NOT_MAC'});
    await expect(binding.reviewRemoteOps!(linuxId)).rejects.toMatchObject({code:'OPS_REQUEST_RECEIVER_NOT_MAC'});
    expect((await binding.reviewRemoteOps!(readyWindowsId)).remoteRequest?.endpointId).toBe(readyWindowsId);
    expect((await binding.reviewRemoteOps!(macId)).remoteRequest?.endpointId).toBe(macId);
  }
  expect(calls).toEqual([]);
},15_000);

fixtureTest('a phone with remote OPS consent sends once and reads only the request from its own call',async(preparationDeadline)=>{
  const f=await fixture(preparationDeadline,'codex');
  const endpointId=crypto.randomUUID(),foreignId=crypto.randomUUID(),calls:Record<string,unknown>[]=[];
  let active=true;
  const remoteOps={devices:async()=>({devices:[{endpointId,displayName:'3호',platform:'darwin',privateValue:'local-only'}]}),
    dispatch:async(body:Record<string,unknown>,allowed:()=>boolean)=>{
      expect(allowed()).toBe(true);
      calls.push(body);
      if(body.operation==='submit')throw Error('receipt lost');
      return {receipt:{version:'ops-request-v1',requestId:body.requestId,state:'completed',createdAt:0,updatedAt:1000,windowOpened:true,
        result:'상대 기기에서 확인함',evidence:'원래 요청 결과'}};
    }};
  const authority={owner:'phone:fixture',active:()=>active,allowedTargets:new Set([f.targetId]),remoteOpsAllowed:true};
  const binding=await bindVoiceRuntime({...f.deps,remoteOps},{kind:'ops'},authority);
  expect(await binding.run('list_ops_devices',{},crypto.randomUUID())).toEqual({devices:[{endpointId,displayName:'3호',platform:'darwin',requestAvailability:'can-request'}]});
  await expect(binding.run('read_remote_ops_request',{endpointId,requestId:foreignId},crypto.randomUUID())).rejects.toThrow('이 통화');
  const draft=await binding.reviewRemoteOps!(endpointId);
  await expect(draft.observe!()).rejects.toThrow('이 통화');
  expect(calls).toEqual([]);
  await expect(draft.send('실행 상태 확인',crypto.randomUUID(),()=>true)).rejects.toThrow('receipt lost');
  await expect(draft.send('실행 상태 확인',crypto.randomUUID(),()=>true)).rejects.toThrow('접수 결과');
  const original=draft.remoteRequest!;
  expect(await binding.run('read_remote_ops_request',original,crypto.randomUUID())).toMatchObject({
    ...original,state:'completed',completed:true,output:'상대 기기에서 확인함\n수행 근거: 원래 요청 결과',
  });
  expect(calls.map(call=>call.operation)).toEqual(['submit','status']);
  expect(calls.every(call=>call.endpointId===endpointId&&call.requestId===original.requestId)).toBe(true);
  active=false;
  await expect(binding.run('read_remote_ops_request',original,crypto.randomUUID())).rejects.toThrow();
  expect(calls).toHaveLength(2);
},15_000);
fixtureTest('a new paired voice binding recovers its original OPS result across ledger restart and endpoint rotation',async(preparationDeadline)=>{
  const f=await fixture(preparationDeadline,'codex');
  const dir=mkdtempSync(join(tmpdir(),'atz-voice-ops-ledger-'));dirs.push(dir);
  const oldEndpoint=crypto.randomUUID(),newEndpoint=crypto.randomUUID(),deviceId=crypto.randomUUID();
  const replacementDevice=crypto.randomUUID(),calls:{endpoint:string;request:Record<string,unknown>}[]=[];
  let rotated=false,active=true,revokeOnStatus=false,revokeOnRecovery=false,fingerprint='control-binding';
  const keys={read:async()=>Buffer.alloc(32,5),create:async()=>Buffer.alloc(32,5)};
  const devices=async()=>({inside:true,devices:[
    {endpointId:oldEndpoint,deviceId:rotated?replacementDevice:deviceId,displayName:'3호',kind:'ops' as const,platform:'darwin' as const},
    ...(rotated?[{endpointId:newEndpoint,deviceId,displayName:'3호 새 연결',kind:'ops' as const,platform:'darwin' as const}]:[]),
  ]});
  const call=async(endpoint:string,request:Record<string,unknown>)=>{
    calls.push({endpoint,request});
    if(request.operation==='submit')throw Error('launch receipt lost after dispatch');
    if(revokeOnStatus)active=false;
    return {ok:true,body:{receipt:{version:'ops-request-v1',requestId:request.requestId,state:'completed',
      createdAt:1000,updatedAt:2000,windowOpened:true,result:'원래 OPS 완료',evidence:'3호 원래 작업 결과'}}};
  };
  const authority={owner:'paired-phone-one',remoteOpsAllowed:true,allowedTargets:new Set([f.targetId]),active:()=>active};
  const connect=(scope:VoiceAuthority=authority)=>bindVoiceRuntime({...f.deps,ops:async()=>({fingerprint,projectId:f.targetId}),
    remoteOps:{devices,durableVoiceReceipts:true,latestVoiceRequestId:async scope=>{
      const id=await new OpsSentLedger(dir,keys).latestVoiceRequestId(scope,Date.now());
      if(revokeOnRecovery)active=false;
      return id;
    },dispatch:createOpsRequestDispatch({
      devices,call,host:{complete:async()=>{throw Error('not used');}},ledger:new OpsSentLedger(dir,keys),
    })}},{kind:'ops'},scope);
  const first=await connect(),draft=await first.reviewRemoteOps!(oldEndpoint);
  const original=draft.remoteRequest!;
  await expect(first.run('read_remote_ops_request',original,requestId())).rejects.toThrow('원래 OPS 요청');
  expect(calls).toEqual([]);
  await expect(draft.send('상태를 확인해 줘',requestId(),()=>true)).rejects.toThrow('receipt lost');
  rotated=true;
  const second=await connect();
  await expect((await connect({...authority,owner:'another-phone'})).run('read_remote_ops_request',original,requestId())).rejects.toThrow('원래 OPS 요청');
  fingerprint='replaced-control-binding';
  await expect((await connect()).run('read_remote_ops_request',original,requestId())).rejects.toThrow('원래 OPS 요청');
  fingerprint='control-binding';
  expect(await second.run('read_remote_ops_request',original,requestId())).toMatchObject({requestId:original.requestId,state:'completed',output:'원래 OPS 완료\n수행 근거: 3호 원래 작업 결과'});
  expect(await second.run('read_remote_ops_request',{...original,endpointId:newEndpoint},requestId())).toMatchObject({state:'completed'});
  const host=new VoiceSessionHost({
    opsReceiptsV1:true,opsRecoveryV1:true,bind:(_target,scope)=>connect(scope),
    credentials:{status:()=>({}),key:async()=>{throw Error('receipt read must not access a provider');},configure:async()=>({})},
  });
  const request={action:'ops.receipt',requestId:requestId(),originalOpsRequestId:original.requestId};
  const recover={action:'ops.recover',requestId:requestId()};
  try{
    const before=calls.length;
    const expected={recoveredOpsRequest:{state:'found',requestId:original.requestId}} as const;
    const empty={recoveredOpsRequest:{state:'empty'}} as const;
    expect(await host.perform(recover,authority)).toEqual(expected);
    expect(await host.perform(recover,{...authority,owner:'another-phone'})).toEqual(empty);
    await expect(host.perform(recover,{...authority,owner:'local'})).rejects.toThrow('읽을 수 없습니다');
    await expect(host.perform(recover,{...authority,remoteOpsAllowed:false})).rejects.toThrow('읽을 수 없습니다');
    await expect(host.perform(recover,{...authority,allowedTargets:new Set(['other-project'])})).rejects.toThrow('허용된 프로젝트');
    revokeOnRecovery=true;
    await expect(host.perform(recover,authority)).rejects.toThrow('권한');
    revokeOnRecovery=false;
    active=true;
    await expect(host.perform({...request,originalOpsRequestId:requestId()},authority)).rejects.toThrow('원래 OPS 요청');
    await expect(host.perform(request,{...authority,owner:'another-phone'})).rejects.toThrow('원래 OPS 요청');
    await expect(host.perform(request,{...authority,remoteOpsAllowed:false})).rejects.toThrow('읽을 수 없습니다');
    await expect(host.perform(request,{...authority,allowedTargets:new Set()})).rejects.toThrow();
    fingerprint='replaced-control-binding';
    expect(await host.perform(recover,authority)).toEqual(empty);
    await expect(host.perform(request,authority)).rejects.toThrow('원래 OPS 요청');
    expect(calls).toHaveLength(before);
    fingerprint='control-binding';
    expect(await host.perform(request,authority)).toEqual({opsReceipt:{requestId:original.requestId,state:'completed',
      result:'원래 OPS 완료',evidence:'3호 원래 작업 결과'}});
    expect(calls).toHaveLength(before+1);
    revokeOnStatus=true;
    await expect(host.perform(request,authority)).rejects.toThrow('권한');
    expect(calls).toHaveLength(before+2);
    await expect(host.perform(request,authority)).rejects.toThrow('권한');
    await expect(second.run('read_remote_ops_request',original,requestId())).rejects.toThrow();
  }finally{await host.shutdown();}
  expect(calls.map(c=>[c.endpoint,c.request.operation,c.request.requestId])).toEqual([
    [oldEndpoint,'submit',original.requestId],[newEndpoint,'status',original.requestId],[newEndpoint,'status',original.requestId],
    [newEndpoint,'status',original.requestId],[newEndpoint,'status',original.requestId],
  ]);
},15_000);

fixtureTest('a voice 전체방 question resolves names with the room router, asks only those devices and reports each answer apart',async(preparationDeadline)=>{
  const f=await fixture(preparationDeadline,'codex'),mac3=crypto.randomUUID(),mac5=crypto.randomUUID(),win2=crypto.randomUUID(),calls:Record<string,unknown>[]=[];
  const now=new Date().toISOString();
  let state='running';
  const remoteOps={devices:async()=>({devices:[
    {endpointId:mac3,deviceId:'mac3',displayName:'아젠투지3호-회사 / 아젠투지(OPS)',kind:'ops' as const,lastSeenAt:now,platform:'darwin' as const},
    {endpointId:mac5,deviceId:'mac5',displayName:'아젠투지5호-집',kind:'ops' as const,lastSeenAt:now,platform:'darwin' as const},
    {endpointId:win2,deviceId:'win2',displayName:'아젠투지2호',kind:'ops' as const,lastSeenAt:now,platform:'win32' as const}]}),
    dispatch:async(body:Record<string,unknown>,active:()=>boolean)=>{
      if(!active())throw Error('revoked');calls.push(body);
      const ids=(body.endpointIds as string[]|undefined)??[mac3,mac5];
      const name=(id:string)=>id===mac3?'아젠투지3호-회사':'아젠투지5호-집';
      return {fanoutId:body.fanoutId,devices:ids.map(id=>({endpointId:id,displayName:name(id),requestId:crypto.randomUUID(),
        receipt:{version:'ops-request-v1',requestId:crypto.randomUUID(),state,createdAt:0,updatedAt:1,windowOpened:true,...(state==='completed'?{result:name(id)+' 답',evidence:'git log'}:{})}}))};
    }};
  const binding=await bindVoiceRuntime({...f.deps,remoteOps},{kind:'ops'},f.authority);
  expect(binding.tools.some(t=>t.name==='prepare_room_question')).toBe(true);
  await expect(binding.reviewRoomQuestion!(['2호'])).rejects.toThrow('지금은 여기서 묻거나 맡길 수 없습니다');
  await expect(binding.reviewRoomQuestion!(['7호'])).rejects.toThrow('맞는 기기가 없습니다');
  const review=await binding.reviewRoomQuestion!(['3호']);expect(calls).toEqual([]);
  expect(review.label).toBe('전체방 질문 · 3호-회사');
  await review.send('빌드 번호 알려줘',crypto.randomUUID(),()=>true);
  expect(calls[0]).toMatchObject({operation:'ask',question:'빌드 번호 알려줘',endpointIds:[mac3]});
  expect(await review.observe!()).toMatchObject({completed:false,output:'3호-회사: 처리 중'});
  state='completed';
  expect(await review.observe!()).toMatchObject({completed:true,observationFinished:true,output:'3호-회사: 아젠투지3호-회사 답'});
  expect(calls[1]).toMatchObject({operation:'ask-wait',fanoutId:calls[0]!.fanoutId,endpointIds:[mac3],timeoutMs:0});
  const all=await binding.reviewRoomQuestion!([]);
  expect(all.label).toBe('전체방 질문 · 물을 수 있는 OPS 모두');
  await all.send('오늘 할 일',crypto.randomUUID(),()=>true);
  const asks=calls.filter(c=>c.operation==='ask');expect(asks.length).toBe(2);expect(asks[1]!.endpointIds).toBeUndefined();
  expect(await all.observe!()).toMatchObject({output:'3호-회사: 아젠투지3호-회사 답\n5호-집: 아젠투지5호-집 답'});
  const phone=await bindVoiceRuntime({...f.deps,remoteOps},{kind:'ops'},{owner:'phone:fixture',active:()=>true,allowedTargets:new Set([f.targetId])});
  expect(phone.reviewRoomQuestion).toBeUndefined();expect(phone.tools.some(t=>t.name==='prepare_room_question')).toBe(false);
},15_000);
async function fixture(preparationDeadline:number,agent:'codex'|'claude'|'hermes'|'agy',longOutput=false){
 const dir=mkdtempSync(join(tmpdir(),'voice-runtime-'));dirs.push(dir);const exe=join(dir,'fixture-cli');writeFileSync(exe,'#!/bin/sh\nif [ "$#" -eq 1 ] && [ "$1" = "--agentstoz-fixture-prepare-only" ]; then exit 0; fi\nstty -echo\n'+(longOutput?'printf \"OLDEST_MARKER\\n\"\nprintf \"%10000s\\n\" padding\n':'')+'printf "READY\\n"\nwhile IFS= read -r line; do printf "GOT:%s\\n" "$line"; done\n',{mode:0o755});
 // Assess the final owned shell normally once; the fixed prep argument exits
 // before stty, markers or input. This is setup, not a voice/service invocation.
 const canonical=realpathSync(exe),root=realpathSync(dir);
 expect(root.startsWith(join(realpathSync(tmpdir()),'voice-runtime-'))).toBe(true);expect(canonical).toBe(join(root,'fixture-cli'));
 expect(readFileSync(canonical,'utf8').startsWith('#!/bin/sh\nif [ "$#" -eq 1 ] && [ "$1" = "--agentstoz-fixture-prepare-only" ]; then exit 0; fi\n')).toBe(true);
 const digest=()=>createHash('sha256').update(readFileSync(canonical)).digest('hex');
 const before=digest();expect(readdirSync(root)).toEqual(['fixture-cli']);
 expect(preparationDeadline-performance.now()).toBeGreaterThan(0);
 const prepared=Bun.spawn([canonical,'--agentstoz-fixture-prepare-only'],{cwd:root,env:{PATH:'/usr/bin:/bin',HOME:root,TMPDIR:root},stdin:'ignore',stdout:'pipe',stderr:'pipe'}),ordinal=++preparationRuns,started=performance.now();
 preparations.add(prepared);
 const preparationBudgetRemainingMilliseconds=Math.max(0,preparationDeadline-performance.now());
 let expired=false;const timer=setTimeout(()=>{expired=true;prepared.kill('SIGKILL');},preparationBudgetRemainingMilliseconds);
 try{
  const [exit,out,err]=await Promise.all([prepared.exited,new Response(prepared.stdout).text(),new Response(prepared.stderr).text()]);
  expect(expired).toBe(false);expect(exit).toBe(0);expect(out).toBe('');expect(err).toBe('');
  expect(realpathSync(exe)).toBe(canonical);expect(digest()).toBe(before);expect(readdirSync(root)).toEqual(['fixture-cli']);
  console.log(JSON.stringify({voiceFixturePreparation:{ordinal,agent,pid:prepared.pid,exitCode:exit,stdoutBytes:Buffer.byteLength(out),stderrBytes:Buffer.byteLength(err),elapsedMilliseconds:performance.now()-started,preparationBudgetRemainingMilliseconds}}));
 }finally{clearTimeout(timer);if(prepared.exitCode===null)prepared.kill('SIGKILL');await prepared.exited;preparations.delete(prepared);}
 const semanticStartedAt=Date.now();
 const service=new AiTerminalService({resolveTarget:async()=>({cwd:dir}),executable:()=>exe});services.push(service);
 const targetId='project_fixture';const session=(await service.perform({operation:'start',requestId:requestId(),targetId,agent,cols:80,rows:24})).session!;
 let active=true,identity='fixed',opsIdentity='ops-fixed';
 const deps={terminal:service,targets:async()=>[{id:targetId,name:'fixture',role:'managed' as const,scope:'main' as const},{id:'another_project',name:'other',role:'managed' as const,scope:'main' as const}],target:async()=>({label:'fixture',fingerprint:identity}),ops:()=>({fingerprint:opsIdentity,projectId:targetId}),recall:()=>({hits:[]}),projectRecall:async(id:string,query:string)=>({scope:'project',id,query,hits:[{title:'프로젝트 결정'}]}),propose:async()=>({state:'pending',saved:false})};
 const authority={owner:'local',active:()=>active};
 const binding=await bindVoiceRuntime(deps,{kind:'workroom',targetId,sessionId:session.id},authority);
 return {service,binding,deps,authority,session,targetId,semanticStartedAt,revoke:()=>{active=false},retarget:()=>{identity='changed'},reattach:()=>{opsIdentity='changed'}};
}
for(const agent of ['codex','claude','hermes','agy'] as const)fixtureTest(`${agent}: voice sends once to bound PTY and input revision blocks stale reviewed draft`,async(preparationDeadline)=>{
 const f=await fixture(preparationDeadline,agent);
 let ready=false;const deadline=Date.now()+3500;while(Date.now()<deadline){const r=await f.service.perform({operation:'read',requestId:requestId(),sessionId:f.session.id,after:0});if((r.chunks??[]).some(c=>c.text.includes('READY'))){ready=true;break;}await Bun.sleep(20);}
 expect(ready).toBe(true);
 const draft=await f.binding.review!('지시');await draft.send('첫 줄\n둘째 줄',requestId(),()=>true);
 let text='';for(let n=0;n<60&&!text.includes('GOT:첫 줄 둘째 줄');n++){const r=await f.service.perform({operation:'read',requestId:requestId(),sessionId:f.session.id,after:0});text=(r.chunks??[]).map(c=>c.text).join('');await Bun.sleep(10);}
 expect(text).toContain('GOT:첫 줄 둘째 줄');
 const observed:any=await draft.observe!();expect(observed.output).toContain('GOT:첫 줄 둘째 줄');expect(observed.output).not.toContain('READY');
 const repeated:any=await draft.observe!();expect(repeated.output).not.toContain('GOT:첫 줄 둘째 줄');
 const stale=await f.binding.review!('old');await f.service.perform({operation:'input',requestId:requestId(),sessionId:f.session.id,data:'new manual input\r'});
 await expect(stale.send('old',requestId(),()=>true)).rejects.toThrow('입력이 변경');
 expect(f.service.inspectSession(f.session.id,f.targetId).state).toBe('running');
},15_000);
fixtureTest('review target remains fixed across OPS reattachment and project replacement',async(preparationDeadline)=>{
 const f=await fixture(preparationDeadline,'codex');const b=await bindVoiceRuntime(f.deps,{kind:'ops'},f.authority);
 const draft=await b.reviewWorkroom!(f.targetId,f.session.id);f.retarget();await expect(draft.send('wrong',requestId(),()=>true)).rejects.toThrow();
 f.reattach();await expect(b.validate()).rejects.toThrow();
},15_000);
fixtureTest('remote OPS tools cannot escape granted project or approve shared memory',async(preparationDeadline)=>{
 const f=await fixture(preparationDeadline,'codex');const b=await bindVoiceRuntime(f.deps,{kind:'ops'},{owner:'remote-device',active:()=>true,allowedTargets:new Set([f.targetId])});
 expect(JSON.stringify(await b.context!())).not.toContain('another_project');
 // list_projects now answers one bounded page (total/offset/nextOffset) instead of a bare 64-row array.
 expect(await b.run('list_projects',{},requestId())).toEqual({total:1,offset:0,nextOffset:null,count:1,projects:[{id:f.targetId,name:'fixture',role:'managed',scope:'main'}]});
 expect(await b.run('resolve_target_alias',{alias:'프로젝트담당자 fixture'},requestId())).toMatchObject({kind:'project',projectId:f.targetId});
 await expect(b.reviewWorkroom!('another_project',f.session.id)).rejects.toThrow();
 await expect(b.run('propose_ops_memory',{title:'기억',body:'내용',evidence:'발언'},requestId())).rejects.toThrow();
 expect(b.tools.some(t=>t.name.includes('approve'))).toBe(false);
},15_000);
fixtureTest('OPS keeps one voice binding while switching to a project delegate and back',async(preparationDeadline)=>{
 const f=await fixture(preparationDeadline,'codex');const b=await bindVoiceRuntime(f.deps,{kind:'ops'},f.authority);
 expect(b.activeTarget!()).toEqual({kind:'ops',label:'AgentsToZ OPS'});
 // No AI named: the running workroom (codex) is reused.
 const connected:any=await b.run('connect_project_delegate',{targetId:f.targetId},requestId());
 expect(connected).toMatchObject({state:'delegate-connected',agent:'codex',reused:true});
 expect(b.activeTarget!()).toMatchObject({kind:'workroom',targetId:f.targetId,sessionId:f.session.id,agent:'codex'});
 // Naming another AI no longer silently lands on the running codex: it opens that AI's workroom.
 // (Deliberate change: this test used to assert agent 'codex' after asking for claude.)
 const claude:any=await b.run('connect_project_delegate',{targetId:f.targetId,agent:'claude'},requestId());
 expect(claude).toMatchObject({state:'delegate-connected',agent:'claude',reused:false});
 expect(claude.activeTarget.sessionId).not.toBe(f.session.id);
 expect(b.activeTarget!()).toMatchObject({kind:'workroom',targetId:f.targetId,sessionId:claude.activeTarget.sessionId,agent:'claude'});
 // Naming the AI that already runs reuses exactly that workroom.
 expect(await b.run('connect_project_delegate',{targetId:f.targetId,agent:'codex'},requestId())).toMatchObject({agent:'codex',reused:true,activeTarget:{sessionId:f.session.id}});
 await expect(b.run('connect_project_delegate',{targetId:f.targetId,agent:'gpt'},requestId())).rejects.toThrow('워크룸 AI');
 expect(await b.run('recall_project_memory',{query:'프로젝트 결정'},requestId())).toMatchObject({scope:'project',id:f.targetId});
 expect((await b.run('read_delegate_workroom',{},requestId()) as any).project).toBe('fixture');
 await b.run('return_to_ops',{},requestId());expect(b.activeTarget!()).toEqual({kind:'ops',label:'AgentsToZ OPS'});
 await expect(b.run('read_delegate_workroom',{},requestId())).rejects.toThrow('먼저 프로젝트 담당자');
},15_000);
fixtureTest('OPS routes app MCP operations through the existing Control workroom review boundary',async(preparationDeadline)=>{
 const f=await fixture(preparationDeadline,'codex'),deadline=f.semanticStartedAt+5_000;
 const b=await bindVoiceRuntime(f.deps,{kind:'ops'},f.authority);
 expect(b.tools.map(tool=>tool.name)).toContain('prepare_ops_instruction');
 const review=await b.reviewOps!();expect(review.label).toBe('fixture · codex');
 await review.send('새 프로젝트 abcde를 만들고 Git과 장기기억을 초기화해',requestId(),()=>true);
 let output='';while(Date.now()<deadline&&!output.includes('abcde')){output=String((await review.observe!() as any).output);await Bun.sleep(10);}
 expect(output).toContain('새 프로젝트 abcde');
},15_000);
test('provider context strips terminal escapes and common credential forms',()=>{
 const result=voiceOutput('\x1b[31mhello\x1b[0m sk-'+ 'x'.repeat(30)+'\npassword=private');expect(result).toContain('hello');expect(result).not.toContain('\x1b');expect(result).not.toContain('private');expect(result).not.toContain('x'.repeat(30));
});

fixtureTest('workroom context and default read use recent bound output with project identity',async(preparationDeadline)=>{
 const f=await fixture(preparationDeadline,'claude',true);
 const end=Date.now()+3500;while(Date.now()<end){const r=await f.service.perform({operation:'read',requestId:requestId(),sessionId:f.session.id,after:0});if(f.service.inspectSession(f.session.id,f.targetId).outputCursor>8)break;await Bun.sleep(20);}
 await f.service.perform({operation:'input',requestId:requestId(),sessionId:f.session.id,data:'현재 로그인 오류를 수정 중\r'});
 let context:any;const deadline=Date.now()+3500;do {context=await (f.binding as any).context?.();if(context?.output?.includes('로그인 오류'))break;await Bun.sleep(20);}while(Date.now()<deadline);
 expect(context?.project).toBe('fixture');expect(context?.agent).toBe('claude');expect(context?.output).toContain('로그인 오류');expect(context?.output).not.toContain('OLDEST_MARKER');expect(context?.output.length).toBeLessThanOrEqual(6000);
 const latest:any=await f.binding.run('read_workroom',{},requestId());expect(latest.output).toContain('로그인 오류');expect(latest.completed).toBe(false);
 expect(f.binding.tools.some(tool=>tool.name==='recall_project_memory')).toBe(true);
 expect(await f.binding.run('recall_project_memory',{query:'프로젝트 결정'},requestId())).toMatchObject({scope:'project',id:f.targetId,query:'프로젝트 결정'});
 f.retarget();await expect((f.binding as any).context()).rejects.toThrow();
},15_000);

fixtureTest('the bound Control workroom shares OPS recall/proposal without gaining cross-project workroom tools',async(preparationDeadline)=>{
 const f=await fixture(preparationDeadline,'codex');let memory='same-ops',proposals=0;
 const deps={...f.deps,target:async()=>({label:'AgentsToZ-Control',fingerprint:'registered',opsMemoryFingerprint:memory}),recall:()=>({hits:[{body:'운영 결정'}]}),propose:async()=>{proposals++;return {state:'pending'};}};
 const b=await bindVoiceRuntime(deps,{kind:'workroom',targetId:f.targetId,sessionId:f.session.id},f.authority);
 expect(b.tools.some(t=>t.name==='recall_ops')).toBe(true);expect(b.tools.some(t=>t.name==='list_projects')).toBe(false);
 expect(b.tools.some(t=>t.name==='recall_project_memory')).toBe(true);
 expect(JSON.stringify(await b.context!())).toContain('same OPS operating memory');expect(await b.run('recall_ops',{query:'결정'},requestId())).toEqual({hits:[{body:'운영 결정'}]});
 await b.run('propose_ops_memory',{title:'운영 방침',body:'한 기억을 사용',evidence:'사용자 결정'},requestId());expect(proposals).toBe(1);
 memory='switched';await expect(b.run('recall_ops',{query:'결정'},requestId())).rejects.toThrow();
},15_000);

fixtureTest('OPS list_projects pages the whole inventory by query/offset and the start context stays compact',async(preparationDeadline)=>{
 const f=await fixture(preparationDeadline,'codex');
 const many=Array.from({length:150},(_,index)=>({id:`synthetic_project_${String(index).padStart(3,'0')}`,name:`프로젝트 ${String(index).padStart(3,'0')} ${'가'.repeat(40)}`,aliases:[`Synthetic ${index} ${'x'.repeat(80)}`],role:index===0?'ops' as const:index===1?'dev' as const:'managed' as const,scope:'main' as const}));
 const b=await bindVoiceRuntime({...f.deps,targets:async()=>[{id:f.targetId,name:'fixture',role:'managed' as const,scope:'main' as const},...many]},{kind:'ops'},f.authority);
 const first:any=await b.run('list_projects',{},requestId());
 expect(first.total).toBe(151);expect(first.projects.length).toBeLessThanOrEqual(40);expect(first.nextOffset).toBe(first.projects.length);
 expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(16_000);
 const next:any=await b.run('list_projects',{offset:first.nextOffset},requestId());expect(next.offset).toBe(first.nextOffset);expect(next.projects[0].id).not.toBe(first.projects[0].id);
 const searched:any=await b.run('list_projects',{query:'synthetic 149'},requestId());
 expect(searched).toMatchObject({total:1,query:'synthetic 149',projects:[{id:'synthetic_project_149'}]});
 await expect(b.run('list_projects',{query:'x',page:2},requestId())).rejects.toThrow('허용되지 않은');
 await expect(b.run('list_projects',{offset:-1},requestId())).rejects.toThrow();
 const context:any=await b.context!();const json=JSON.stringify(context);
 expect(Buffer.byteLength(json)).toBeLessThan(24_000);
 expect(context.projects).toBeUndefined();
 expect(context.counts).toMatchObject({projects:151,worktrees:0});
 expect(context.ops).toEqual([{id:'synthetic_project_000',name:many[0]!.name}]);expect(context.dev).toEqual([{id:'synthetic_project_001',name:many[1]!.name}]);
 expect(context.running).toEqual([{targetId:f.targetId,name:'fixture',agent:'codex',sessionId:f.session.id}]);
 expect(context.hint).toContain('list_projects');
},15_000);

fixtureTest('OPS instructions reuse the running OPS workroom, else the saved OPS AI, else codex; a named AI wins',async(preparationDeadline)=>{
 // Running OPS workroom (codex): no AI named → reused as is.
 const f=await fixture(preparationDeadline,'codex');let saved:'agy'|null='agy';
 const b=await bindVoiceRuntime({...f.deps,opsAgent:()=>saved},{kind:'ops'},f.authority);
 expect(await b.reviewOps!()).toMatchObject({label:'fixture · codex',agent:'codex',reused:true});
 // Named AI that is not running → that AI's workroom is opened, then reused.
 expect(await b.reviewOps!('claude')).toMatchObject({agent:'claude',reused:false});
 expect(await b.reviewOps!('claude')).toMatchObject({agent:'claude',reused:true});
 // Nothing running: the AI this device last opened OPS with, then codex.
 const idle=await fixture(preparationDeadline,'codex');await idle.service.perform({operation:'close',requestId:requestId(),sessionId:idle.session.id});
 const fresh=await bindVoiceRuntime({...idle.deps,opsAgent:()=>saved},{kind:'ops'},idle.authority);
 expect(await fresh.reviewOps!()).toMatchObject({agent:'agy',reused:false});
 const other=await fixture(preparationDeadline,'codex');await other.service.perform({operation:'close',requestId:requestId(),sessionId:other.session.id});saved=null;
 const plain=await bindVoiceRuntime({...other.deps,opsAgent:()=>saved},{kind:'ops'},other.authority);
 expect(await plain.reviewOps!()).toMatchObject({agent:'codex',reused:false});
},30_000);

fixtureTest('OPS tools teach the spoken AI names and accept an AI for OPS instructions',async(preparationDeadline)=>{
 const f=await fixture(preparationDeadline,'codex');const b=await bindVoiceRuntime(f.deps,{kind:'ops'},f.authority);
 const tool=(name:string)=>b.tools.find(t=>t.name===name)!;
 for(const name of ['connect_project_delegate','prepare_ops_instruction','start_workroom']){
  const agent=(tool(name).parameters as any).properties.agent;expect(agent.enum).toEqual(['codex','claude','hermes','agy']);
  expect(tool(name).description+agent.description).toContain('안티그래비티');
 }
 expect((tool('prepare_ops_instruction').parameters as any).required).toEqual(['text']);
 expect((tool('list_projects').parameters as any).required).toEqual([]);
 expect(tool('resolve_target_alias').description).toContain('바이브2');
},15_000);
