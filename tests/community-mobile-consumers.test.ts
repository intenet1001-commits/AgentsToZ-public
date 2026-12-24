import {afterEach,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createCommunityMobileConsumers,communityMobileWorkroomEffortPolicy} from '../src/communityMobileConsumers';
import {CommunityDeviceAuthorization,CommunityMobileUseSession} from '../src/communityMobilePrincipal';
import {RemoteTeamStore} from '../src/remoteTeamHost';
import {CommunityAdapterAuthorization} from '../src/communityAdapterAuthorization';
import {WorkroomBrowserHost} from '../src/workroomBrowserHost';
import type {BrowserCdp} from '../src/workroomCdpTransport';
import type {CommunityMobileEffectGuard,CommunityMobilePrincipal} from '../src/communityMobileControlTypes';
const fixture=JSON.parse(readFileSync(new URL('../native/screen-control/Tests/Fixtures/community-mobile-control-v2.json',import.meta.url),'utf8'));
const clean:(()=>void)[]=[];afterEach(()=>{for(const f of clean.splice(0))f();});
async function setup(options:{browser?:any}={}){
  const now=fixture.now,authority=fixture.authority;
  const mobile=await CommunityDeviceAuthorization.fromEnvelope(fixture.envelopes.mobile,authority,{deviceKind:'mobile',communityId:fixture.mobileAuthorization.communityId,deviceId:fixture.mobileAuthorization.deviceId},now);
  const receiver=await CommunityDeviceAuthorization.fromEnvelope(fixture.envelopes.receiver,authority,{deviceKind:'desktop',communityId:fixture.receiverAuthorization.communityId,deviceId:fixture.receiverAuthorization.deviceId},now);
  const use=await CommunityMobileUseSession.fromEnvelope(fixture.envelopes.use,mobile,{sessionId:fixture.useSession.sessionId},now),principal={receiver,mobile,use};
  const store=RemoteTeamStore.memory();clean.push(()=>store.close());const state={allowed:true,live:true,launches:0,inputs:0,browser:0,settings:0,workroomCurrent:true,revokeDuringWorkroomRead:false,nativeReads:0,revokeOnNativeRead:0,policy:'auto' as 'auto'|'recommend'|'off',created:[] as any[],unstartedMembers:[] as string[],closed:[] as string[],
    waiting:{waiting:{reason:'confirm',note:'결제하기',site:'',approve:{requestId:'ai_pay_request_1',observationId:'obs-7',kind:'payment'}},dialog:null,site:'https://shop.test'} as any,approvals:[] as any[],approveLost:false,takes:0};
  const project={projectId:'registered-project',identity:'a'.repeat(64),name:'시험 프로젝트',isCurrent:()=>state.allowed},scope={grantScope:createHash('sha256').update(JSON.stringify([receiver.body.communityId,receiver.body.enrollmentId,receiver.body.controlKey])).digest('hex'),active:()=>state.live};
  const teams=new Map<string,any>();
  const service={store:{byRequest:(id:string)=>[...teams.values()].find(t=>t.requestId===id)??null,get:(id:string)=>teams.get(id)??null,save:(t:any)=>teams.set(t.id,t)},refreshMembers(){},
    create:async(r:any,_caller:any,guard:any)=>{await guard.beforeEffect();expect(guard.active()).toBe(true);state.launches++;
      state.created.push(r);
      const team={id:crypto.randomUUID(),requestId:r.requestId,projectId:r.portId,state:'active',
        members:r.members.map((one:any,index:number)=>({id:`m${index+1}`,name:one.name??`m${index+1}-${one.agent}`,agent:one.agent,...(one.role?{role:one.role}:{}),
          sessionId:state.unstartedMembers.includes(`m${index+1}`)?null:`fixture-session-${index+1}`,targetId:'fixture-target',execution:{kind:'workroom'},state:'working'}))};
      teams.set(team.id,team);return{team};},
    host:{session:()=>({state:'running'}),instruct:async(i:any)=>{await i.guard.beforeEffect();state.inputs++;return'written';},close:async(id:string)=>{state.inputs++;state.closed.push(id);}}};
  const adapter=new CommunityAdapterAuthorization({verifiedMain:true,request:async r=>{state.nativeReads++;if(state.nativeReads===state.revokeOnNativeRead)state.workroomCurrent=false;return{success:true,halted:false,authorized:state.live,capability:r.capability,communityId:receiver.body.communityId,profileId:receiver.body.profileId,deviceId:receiver.body.deviceId,revision:receiver.body.revision,expiresAt:now+90_000,desktopGrant:false};}},()=>now);
  const consumers=createCommunityMobileConsumers({teams:{store,service:()=>service as never,projects:async()=>[project],authorizeOwn:async()=>scope},
    adapter,now:()=>now,effortSetting:{get:()=>state.policy==='auto',set:()=>false,getMode:()=>state.policy},workrooms:async()=>{await Promise.resolve();if(state.revokeDuringWorkroomRead)state.workroomCurrent=false;return state.allowed?[{sessionId:'fixture-session',targetId:'fixture-target',label:'실제 허용 워크룸',isCurrent:()=>state.allowed&&state.workroomCurrent}]:[];},
    terminal:{runningSession:()=>({targetId:'fixture-target'}) as never,workspaceEffort:()=>({mode:state.policy,auto:state.policy==='auto'}),reevaluateCommonEffort:async i=>{const p=await i.effortPolicy({get:()=>state.policy==='auto',set:()=>false,getMode:()=>state.policy});await p.beforeEffect?.();if(p.mode==='auto')state.settings++;return{mode:p.mode,auto:p.mode==='auto'};}},
    browser:options.browser??{mobileContinuation:()=>state.allowed?'https://example.test/work':null,mobileContexts:()=>state.allowed?[{workspaceId:'fixture-workspace',epoch:3,sessionId:'fixture-session',targetId:'fixture-target',label:'허용 브라우저'}]:[],mobileAgent:async(_w,_e,r,g)=>{await g.beforeEffect();if(!g.active())throw Error('revoked');state.browser++;return{success:true,workspace:{receipt:{state:'applied',id:r.requestId},observation:{id:'observed',title:'제목',text:'문서',elements:[{selector:'#ok',name:'확인',role:'button'}]}}} as never;},
      mobileWaiting:(w,e)=>{if(!state.allowed||w!=='fixture-workspace'||e!==3)throw Error('ended');return state.waiting as never;},
      mobileApprove:async(w,e,a,g)=>{await g.beforeEffect();if(!g.active())throw Error('revoked');state.approvals.push({w,e,...a});if(state.approveLost)throw Error('lost after effect');return{success:true} as never;},
      mobileTake:async(w,e,g)=>{await g.beforeEffect();if(!g.active())throw Error('revoked');state.takes++;return{success:true} as never;}},
  });
  const guard=(id=fixture.effect.operationId):CommunityMobileEffectGuard=>({operationId:id,createdAt:fixture.effect.createdAt,active:()=>state.live,beforeEffect:async()=>{if(!state.live)throw Error('revoked');}});
  return{consumers,principal,store,state,project,scope,guard};
}
test('prepare is effect-free, projects are default-none and mobile Teams has no invented portal endpoint',async()=>{
  const f=await setup(),c={kind:'teams',op:'projects'},p=await f.consumers.prepare(f.principal,'mobile-teams','query',c);
  expect(f.state.launches).toBe(0);expect(await p.run(f.guard())).toEqual({projects:[]});f.store.set(0,[f.project],f.scope.grantScope,()=>true);
  const rows=await p.run(f.guard()) as {projects:{context:string;name:string}[]};expect(rows.projects).toHaveLength(1);expect(JSON.stringify(rows)).not.toContain('registered-project');expect(JSON.stringify(rows)).not.toContain('endpoint');
  const create=await f.consumers.prepare(f.principal,'mobile-teams','effect',{kind:'teams',op:'create',project:rows.projects[0]!.context,title:'팀',goal:'검토',member:{agent:'codex',task:'검토해 주세요',model:'gpt-6.1-sol',effort:'medium'}});
  expect(f.state.launches).toBe(0);const first=await create.run(f.guard());expect(first).toMatchObject({outcome:'accepted'});expect(f.state.launches).toBe(1);
  expect(await create.run(f.guard())).toEqual(first);expect(f.state.launches).toBe(1);
  expect(await f.consumers.readReceipt!(f.principal,'mobile-teams',create.scope,fixture.effect.operationId,fixture.effect.createdAt)).toEqual({state:'result',result:first});
  f.state.allowed=false;expect(await f.consumers.authorizeReceipt(f.principal,'mobile-teams',create.scope)).toBe(false);await expect(create.run(f.guard())).rejects.toThrow('권한');expect(f.state.launches).toBe(1);
});
/** Another transfer id for the same moment: the guard's UUIDv7 prefix has to stay the receipt's `createdAt`. */
const nthOperationId=(n:number)=>`${fixture.effect.operationId.slice(0,24)}${n.toString(16).padStart(12,'0')}`;
type PlannedTeam={plan:string|null;revision?:string;digest?:string;expiresInSeconds?:number;project?:string;
  members?:{name:string;agent:string;role:string;task:string}[];excluded:{agent:string;reason:string}[]};
async function planned(f:Awaited<ReturnType<typeof setup>>,members:unknown[],id?:string){
  f.store.set(f.store.revision(),[f.project],f.scope.grantScope,()=>true);
  const list=await f.consumers.prepare(f.principal,'mobile-teams','query',{kind:'teams',op:'projects'});
  const rows=await list.run(f.guard(id)) as {projects:{context:string}[]};
  const plan=await f.consumers.prepare(f.principal,'mobile-teams','query',{kind:'teams',op:'plan',project:rows.projects[0]!.context,title:'빌드 문제 수정',goal:'원인을 찾고 검토한다',members});
  return await plan.run(f.guard(id)) as PlannedTeam;
}

test('a team plan starts nothing, names the members that will actually start and shows the excluded ones',async()=>{
  const f=await setup();
  const result=await planned(f,[{agent:'codex',task:'원인을 찾고 고친다'},{agent:'claude',task:'수정본을 검토한다',role:'reviewer'},
    {agent:'codex',task:'다른 Mac에서 돌린다',remote:{deviceId:fixture.receiverAuthorization.deviceId,endpointId:fixture.useSession.sessionId,projectId:'registered-project'}}]);
  expect(f.state.launches).toBe(0);
  expect(result.members).toEqual([{name:'m1-codex',agent:'codex',role:'worker',task:'원인을 찾고 고친다'},
    {name:'m2-claude',agent:'claude',role:'reviewer',task:'수정본을 검토한다'}]);
  expect(result.excluded).toHaveLength(1);
  expect(result.excluded[0]!.reason).toContain('다른 Mac');
  expect(result.expiresInSeconds).toBeGreaterThan(0);
  // The plan is a reference, not the project or a path: nothing internal leaks into what the phone keeps.
  expect(JSON.stringify(result)).not.toContain('registered-project');
  const start=await f.consumers.prepare(f.principal,'mobile-teams','effect',{kind:'teams',op:'create',plan:result.plan,revision:result.revision,digest:result.digest});
  expect(f.state.launches).toBe(0);
  const accepted=await start.run(f.guard()) as {outcome:string;ref:string;generation:string};
  expect(accepted.outcome).toBe('accepted');expect(f.state.launches).toBe(1);
  // Exactly the confirmed plan reaches the existing team service, as internal members of the chosen project.
  expect(f.state.created).toHaveLength(1);
  expect(f.state.created[0]).toMatchObject({portId:'registered-project',title:'빌드 문제 수정',goal:'원인을 찾고 검토한다'});
  expect(f.state.created[0].members).toEqual([{agent:'codex',task:'원인을 찾고 고친다',name:'m1-codex',surface:'internal'},
    {agent:'claude',task:'수정본을 검토한다',role:'reviewer',name:'m2-claude',surface:'internal'}]);
  const status=await f.consumers.prepare(f.principal,'mobile-teams','query',{kind:'teams',op:'status',ref:accepted.ref,generation:accepted.generation});
  const read=await status.run(f.guard()) as {state:string;members:{id:string;name:string;agent:string;role:string;state:string}[]};
  expect(read.state).toBe('active');
  expect(read.members.map(one=>[one.id,one.agent,one.role])).toEqual([['m1','codex','worker'],['m2','claude','reviewer']]);
});

test('a plan a second transfer id reuses opens the work it already started, and an expired or changed plan starts nothing',async()=>{
  const f=await setup(),result=await planned(f,[{agent:'codex',task:'원인을 찾는다'}]);
  const first=await (await f.consumers.prepare(f.principal,'mobile-teams','effect',{kind:'teams',op:'create',plan:result.plan,revision:result.revision,digest:result.digest})).run(f.guard()) as {ref:string};
  expect(f.state.launches).toBe(1);
  // 「두 탭이 같은 계획을 서로 다른 전송 ID로 시작해도 이미 생성된 원래 작업을 확인하게 한다」
  const again=await (await f.consumers.prepare(f.principal,'mobile-teams','effect',{kind:'teams',op:'create',plan:result.plan,revision:result.revision,digest:result.digest}))
    .run(f.guard(nthOperationId(2))) as {ref:string};
  expect(again.ref).toBe(first.ref);expect(f.state.launches).toBe(1);
  // A digest or revision that is not the confirmed one never starts anything.
  const other=await planned(f,[{agent:'claude',task:'다른 계획'}],nthOperationId(3));
  await expect(f.consumers.prepare(f.principal,'mobile-teams','effect',{kind:'teams',op:'create',plan:other.plan,revision:result.revision,digest:other.digest})).rejects.toThrow('계획');
  await expect(f.consumers.prepare(f.principal,'mobile-teams','effect',{kind:'teams',op:'create',plan:other.plan,revision:other.revision,digest:result.digest})).rejects.toThrow('계획');
  expect(f.state.launches).toBe(1);
});

test('a plan team addresses one member and a stop separates the members it really closed',async()=>{
  const f=await setup();f.state.unstartedMembers=['m2'];
  const result=await planned(f,[{agent:'codex',task:'고친다'},{agent:'claude',task:'검토한다',role:'reviewer'}]);
  const team=await (await f.consumers.prepare(f.principal,'mobile-teams','effect',{kind:'teams',op:'create',plan:result.plan,revision:result.revision,digest:result.digest})).run(f.guard()) as {ref:string;generation:string};
  const address=(op:string,extra:Record<string,unknown>)=>f.consumers.prepare(f.principal,'mobile-teams','effect',{kind:'teams',op,ref:team.ref,generation:team.generation,...extra});
  // An instruction on a plan team always names its member: there is no implicit first member to type into.
  await expect(address('instruct',{text:'진행 상황을 알려줘'})).rejects.toThrow('팀원');
  await expect(address('instruct',{text:'진행 상황을 알려줘',member:'m9'})).resolves.toBeDefined();
  const one=await (await address('instruct',{text:'진행 상황을 알려줘',member:'m1'})).run(f.guard(nthOperationId(4))) as {member:string;delivery:string};
  expect(one).toEqual({outcome:'instructed',member:'m1',delivery:'written'} as never);
  // A member that never started is not evidence of a stop; the one that ran reports its own close.
  const stop=await (await address('cancel',{})).run(f.guard(nthOperationId(5))) as {closed:string[];unstarted:string[]};
  expect(stop).toEqual({outcome:'cancelled',closed:['m1'],unstarted:['m2']} as never);
  expect(f.state.closed).toEqual(['fixture-session-1']);
});

test('an older phone keeps the single-member commands and status shape it validates',async()=>{
  const f=await setup();f.store.set(0,[f.project],f.scope.grantScope,()=>true);
  const list=await f.consumers.prepare(f.principal,'mobile-teams','query',{kind:'teams',op:'projects'});
  const rows=await list.run(f.guard()) as {projects:{context:string}[]};
  const legacy=await (await f.consumers.prepare(f.principal,'mobile-teams','effect',{kind:'teams',op:'create',project:rows.projects[0]!.context,title:'팀',goal:'검토',member:{agent:'codex',task:'검토해 주세요'}})).run(f.guard()) as {ref:string;generation:string};
  const status=await (await f.consumers.prepare(f.principal,'mobile-teams','query',{kind:'teams',op:'status',ref:legacy.ref,generation:legacy.generation})).run(f.guard());
  expect(Object.keys(status as object).sort()).toEqual(['delivery','generation','ref','state']);
  // The member field belongs to a confirmed plan: a single-member record refuses it instead of guessing.
  await expect(f.consumers.prepare(f.principal,'mobile-teams','effect',{kind:'teams',op:'instruct',ref:legacy.ref,generation:legacy.generation,text:'계속',member:'m1'})).rejects.toThrow('팀원');
  const instructed=await (await f.consumers.prepare(f.principal,'mobile-teams','effect',{kind:'teams',op:'instruct',ref:legacy.ref,generation:legacy.generation,text:'계속'})).run(f.guard(nthOperationId(6)));
  expect(instructed).toEqual({outcome:'instructed',delivery:'written'} as never);
  const cancelled=await (await f.consumers.prepare(f.principal,'mobile-teams','effect',{kind:'teams',op:'cancel',ref:legacy.ref,generation:legacy.generation})).run(f.guard(nthOperationId(7)));
  expect(cancelled).toEqual({outcome:'cancelled'} as never);
});

test('fake principals, alternate commands and caller-owned scopes never reach actual consumers',async()=>{
  const f=await setup();await expect(f.consumers.prepare({...f.principal,mobile:{...f.principal.mobile}} as unknown as CommunityMobilePrincipal,'mobile-teams','query',{kind:'teams',op:'projects'})).rejects.toThrow('등록');
  for(const c of [{kind:'teams',op:'create',path:'/anywhere'},{kind:'browser',op:'connect'},{kind:'agent-settings',op:'set-mode',mode:'auto'}])await expect(f.consumers.prepare(f.principal,`mobile-${c.kind}` as never,'effect',c)).rejects.toThrow();
  expect(f.state.launches+f.state.settings+f.state.browser).toBe(0);
});
test.each(['auto','recommend','off'] as const)('mobile settings reuses the existing %s CLI policy and never mutates it',async mode=>{
  const f=await setup();f.state.policy=mode;const list=await f.consumers.prepare(f.principal,'mobile-agent-settings','query',{kind:'agent-settings',op:'contexts'}),r=await list.run(f.guard()) as {contexts:{context:string}[]};
  const action=await f.consumers.prepare(f.principal,'mobile-agent-settings','effect',{kind:'agent-settings',op:'evaluate',context:r.contexts[0]!.context,text:'권한 격리 검토'});expect(f.state.settings).toBe(0);await action.run(f.guard());expect(f.state.settings).toBe(mode==='auto'?1:0);expect(f.state.policy).toBe(mode);
});
test('owned browser effects bind current context, epoch and observed selector; withdrawal prevents the queued effect',async()=>{
  const f=await setup(),list=await f.consumers.prepare(f.principal,'mobile-browser','query',{kind:'browser',op:'contexts'}),r=await list.run(f.guard()) as {contexts:{context:string}[]};
  const prepared=await f.consumers.prepare(f.principal,'mobile-browser','effect',{kind:'browser',op:'click',context:r.contexts[0]!.context,observationId:'observed',selector:'#ok'});expect(f.state.browser).toBe(0);f.state.live=false;await expect(prepared.run(f.guard())).rejects.toThrow();expect(f.state.browser).toBe(0);
});

test('browser continuation only reads the current personal address using a live mobile browser grant',async()=>{
  const f=await setup(),command={kind:'browser',op:'continuation'};
  const offer=await f.consumers.prepare(f.principal,'mobile-browser','query',command);
  let effectChecks=0;
  const queryGuard={...f.guard(),beforeEffect:async()=>{++effectChecks;}};
  expect(await offer.run(queryGuard)).toEqual({url:'https://example.test/work'});
  expect(effectChecks).toBe(0);
  expect(f.state.nativeReads).toBe(1);
  expect(f.state.browser).toBe(0);
  f.state.allowed=false;
  expect(await offer.run(queryGuard)).toEqual({url:null});
  await expect(f.consumers.prepare(f.principal,'mobile-browser','query',{...command,context:'target'})).rejects.toThrow();
  f.state.live=false;
  await expect(offer.run({...queryGuard,active:()=>true})).rejects.toThrow();
  expect(f.state.nativeReads).toBe(3);
  await expect(offer.run(queryGuard)).rejects.toThrow();
  expect(f.state.nativeReads).toBe(3);
});

test('a verified mobile Teams-only scope cannot turn its receiver CLI effort auto on',async()=>{
  const f=await setup(),point=Buffer.from(fixture.authority.issuerPublicKey,'base64url'),d=Buffer.alloc(32);d[31]=fixture.softwareKeyScalars.issuer;
  const key=await crypto.subtle.importKey('jwk',{kty:'EC',crv:'P-256',x:point.subarray(1,33).toString('base64url'),y:point.subarray(33).toString('base64url'),d:d.toString('base64url')},{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
  const narrow=async(envelope:any)=>{const value=JSON.parse(Buffer.from(envelope.payload,'base64url').toString('utf8'));value[4].capabilities=value[4].capabilities.filter((v:string)=>v!=='computer-use.agent-settings');const bytes=Buffer.from(JSON.stringify(value));return{payload:bytes.toString('base64url'),signature:Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,Buffer.concat([Buffer.from('agentstoz.community-access.response/v2\0'),bytes]))).toString('base64url')};};
  const mobile=await CommunityDeviceAuthorization.fromEnvelope(await narrow(fixture.envelopes.mobile),fixture.authority,{deviceKind:'mobile',communityId:fixture.mobileAuthorization.communityId,deviceId:fixture.mobileAuthorization.deviceId},fixture.now);
  const use=await CommunityMobileUseSession.fromEnvelope(await narrow(fixture.envelopes.use),mobile,{sessionId:fixture.useSession.sessionId},fixture.now);let nativeReads=0;
  const adapter=new CommunityAdapterAuthorization({verifiedMain:true,request:async()=>{nativeReads++;throw Error('must not request settings');}},()=>fixture.now);
  const policy=await communityMobileWorkroomEffortPolicy(adapter,{receiver:f.principal.receiver,mobile,use},f.guard(),()=>fixture.now)({get:()=>true,set:()=>false,getMode:()=> 'auto'});
  expect(policy.mode).toBe('off');expect(await policy.beforeEffect?.()).toBe(false);expect(nativeReads).toBe(0);
});

async function changedReceiver(change:(body:any)=>void){
  const value=JSON.parse(Buffer.from(fixture.envelopes.receiver.payload,'base64url').toString('utf8'));change(value[4]);
  const point=Buffer.from(fixture.authority.issuerPublicKey,'base64url'),d=Buffer.alloc(32);d[31]=fixture.softwareKeyScalars.issuer;
  const key=await crypto.subtle.importKey('jwk',{kty:'EC',crv:'P-256',x:point.subarray(1,33).toString('base64url'),y:point.subarray(33).toString('base64url'),d:d.toString('base64url')},{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
  const bytes=Buffer.from(JSON.stringify(value)),envelope={payload:bytes.toString('base64url'),signature:Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,Buffer.concat([Buffer.from('agentstoz.community-access.response/v2\0'),bytes]))).toString('base64url')};
  return CommunityDeviceAuthorization.fromEnvelope(envelope,fixture.authority,{deviceKind:'desktop',communityId:fixture.receiverAuthorization.communityId,deviceId:fixture.receiverAuthorization.deviceId},fixture.now);
}
test.each(['teams','agent-settings','browser'] as const)('immutable %s receipts survive an unrelated policy revision while execution contexts stay policy-pinned',async kind=>{
  const f=await setup(),purpose=`mobile-${kind}` as const;
  let command:Record<string,unknown>;
  if(kind==='teams'){
    f.store.set(0,[f.project],f.scope.grantScope,()=>true);const list=await f.consumers.prepare(f.principal,purpose,'query',{kind,op:'projects'}),rows=await list.run(f.guard()) as {projects:{context:string}[]};
    command={kind,op:'create',project:rows.projects[0]!.context,title:'팀',goal:'검토',member:{agent:'codex',task:'검토해 주세요',model:'gpt-6.1-sol',effort:'medium'}};
  }else{
    const list=await f.consumers.prepare(f.principal,purpose,'query',{kind,op:'contexts'}),rows=await list.run(f.guard()) as {contexts:{context:string}[]};
    command=kind==='browser'?{kind,op:'click',context:rows.contexts[0]!.context,observationId:'observed',selector:'#ok'}:{kind,op:'evaluate',context:rows.contexts[0]!.context,text:'권한 격리 검토'};
  }
  const action=await f.consumers.prepare(f.principal,purpose,'effect',command),original=await action.run(f.guard());
  const count=()=>f.state.launches+f.state.settings+f.state.browser,once=count();expect(once).toBe(1);
  const receiver=await changedReceiver(b=>{b.revision++;b.name='같은 Mac / 새 표시 이름';b.capabilities=b.capabilities.filter((c:string)=>c!==(kind==='browser'?'teams.run':'computer-use.browser'));}),current={...f.principal,receiver};
  expect(receiver.policyDigest).not.toBe(f.principal.receiver.policyDigest);
  expect(await f.consumers.authorizeReceipt(current,purpose,action.scope)).toBe(true);
  expect(await f.consumers.readReceipt!(current,purpose,action.scope,fixture.effect.operationId,fixture.effect.createdAt)).toEqual({state:'result',result:original});
  await expect(f.consumers.prepare(current,purpose,'effect',command)).rejects.toThrow('대상');
  // A duplicate backend execution remains an immutable receipt lookup, never another AI/PTY/browser action.
  expect(await action.run(f.guard())).toEqual(original);expect(count()).toBe(once);
  const required=kind==='teams'?'teams.run':`computer-use.${kind}`;
  const revoked={...f.principal,receiver:await changedReceiver(b=>{b.revision++;b.capabilities=b.capabilities.filter((c:string)=>c!==required);})};
  expect(await f.consumers.authorizeReceipt(revoked,purpose,action.scope)).toBe(false);
  await expect(f.consumers.readReceipt!(revoked,purpose,action.scope,fixture.effect.operationId,fixture.effect.createdAt)).rejects.toThrow('범위');
  const differentEpoch={...f.principal,receiver:await changedReceiver(b=>{b.revision++;b.keyEpoch++;})};
  expect(await f.consumers.authorizeReceipt(differentEpoch,purpose,action.scope)).toBe(false);
  f.state.allowed=false;expect(await f.consumers.authorizeReceipt(current,purpose,action.scope)).toBe(false);expect(count()).toBe(once);
});

test.each(['endpoint-during-resolve','initial-native-policy','final-native-policy'] as const)('settings withdrawal at %s never reaches the existing CLI effect',async race=>{
  const f=await setup(),purpose='mobile-agent-settings',kind='agent-settings',list=await f.consumers.prepare(f.principal,purpose,'query',{kind,op:'contexts'}),rows=await list.run(f.guard()) as {contexts:{context:string}[]};
  const command={kind,op:'evaluate',context:rows.contexts[0]!.context,text:'권한 격리와 동시성을 검토해 주세요'},action=await f.consumers.prepare(f.principal,purpose,'effect',command);
  expect(f.state.settings).toBe(0);
  if(race==='endpoint-during-resolve')f.state.revokeDuringWorkroomRead=true;
  else f.state.revokeOnNativeRead=race==='initial-native-policy'?1:2;
  await expect(action.run(f.guard())).rejects.toThrow();expect(f.state.settings).toBe(0);
  if(race==='final-native-policy')expect(f.state.nativeReads).toBe(2);
  expect(await f.consumers.authorizeReceipt(f.principal,purpose,action.scope)).toBe(false);
});

// F12 — phone approval of browser waits. The phone reads what the AI waits for, allows the one paused sensitive action it
// read, or takes control back for the person (who continues on the Mac). Dialogs are read only.
async function browserContext(f:Awaited<ReturnType<typeof setup>>){
  const list=await f.consumers.prepare(f.principal,'mobile-browser','query',{kind:'browser',op:'contexts'});
  return ((await list.run(f.guard())) as {contexts:{context:string}[]}).contexts[0]!.context;
}
async function readWaiting(f:Awaited<ReturnType<typeof setup>>,context:string){
  const q=await f.consumers.prepare(f.principal,'mobile-browser','query',{kind:'browser',op:'waiting',context});
  return await q.run(f.guard()) as {waiting:{reason:string;note:string;site:string;approval:string|null;action:string|null}|null;dialog:{type:string;message:string}|null;site:string};
}
test('the waiting read is feature-gated, effect-free and names the paused action by an opaque approval, never the AI request id',async()=>{
  const f=await setup(),ops=f.consumers.capabilities('mobile-browser').map(d=>`${d.mode}:${d.op}`);
  // The original six stay as they were; the new ones only add (an older phone ignores what it does not call).
  expect(ops).toEqual(['query:contexts','query:observe','query:continuation','effect:click','effect:fill','effect:select','query:waiting','effect:approve','effect:take']);
  const context=await browserContext(f),read=await readWaiting(f,context);
  expect(read).toMatchObject({waiting:{reason:'confirm',note:'결제하기',site:'',action:'payment'},dialog:null,site:'https://shop.test'});
  expect(Object.keys(read).sort()).toEqual(['dialog','site','waiting']);
  expect(Object.keys(read.waiting!).sort()).toEqual(['action','approval','note','reason','site']);
  expect(read.waiting!.approval).toMatch(/^[0-9a-f-]{36}$/);
  expect(JSON.stringify(read)).not.toContain('ai_pay_request_1');expect(JSON.stringify(read)).not.toContain('obs-7');
  expect(f.state.approvals).toHaveLength(0);expect(f.state.takes).toBe(0);
  // The same paused action reads as the same approval; nothing to allow reads as null.
  expect((await readWaiting(f,context)).waiting!.approval).toBe(read.waiting!.approval);
  f.state.waiting={waiting:{reason:'login',note:'로그인해 주세요',site:'https://id.test',approve:null},dialog:{type:'confirm',message:'정말 삭제할까요?'},site:'https://shop.test'};
  expect(await readWaiting(f,context)).toEqual({waiting:{reason:'login',note:'로그인해 주세요',site:'https://id.test',approval:null,action:null},dialog:{type:'confirm',message:'정말 삭제할까요?'},site:'https://shop.test'});
  // A read is a query: it never prepares as an effect, and takes no other field.
  await expect(f.consumers.prepare(f.principal,'mobile-browser','effect',{kind:'browser',op:'waiting',context})).rejects.toThrow();
  await expect(f.consumers.prepare(f.principal,'mobile-browser','query',{kind:'browser',op:'waiting',context,extra:1})).rejects.toThrow();
  // Dialogs are answered on the Mac: there is no phone dialog operation.
  await expect(f.consumers.prepare(f.principal,'mobile-browser','effect',{kind:'browser',op:'dialog',context,accept:true})).rejects.toThrow();
});
test('the phone allows the paused action once under its operation id; a resend is the receipt, never a second approval',async()=>{
  const f=await setup(),context=await browserContext(f),{waiting}=await readWaiting(f,context);
  const command={kind:'browser',op:'approve',context,approval:waiting!.approval};
  const prepared=await f.consumers.prepare(f.principal,'mobile-browser','effect',command);expect(f.state.approvals).toHaveLength(0);
  const first=await prepared.run(f.guard());expect(first).toEqual({outcome:'approved'});
  expect(f.state.approvals).toEqual([{w:'fixture-workspace',e:3,requestId:'ai_pay_request_1',observationId:'obs-7'}]);
  expect(await prepared.run(f.guard())).toEqual(first);expect(f.state.approvals).toHaveLength(1);
  expect(await f.consumers.readReceipt!(f.principal,'mobile-browser',prepared.scope,fixture.effect.operationId,fixture.effect.createdAt)).toEqual({state:'result',result:first});
  // The same operation id with another command is refused, not run.
  const other=await f.consumers.prepare(f.principal,'mobile-browser','effect',{kind:'browser',op:'take',context});
  await expect(other.run(f.guard())).rejects.toThrow('바뀌었습니다');expect(f.state.takes).toBe(0);
});
test('a stale or foreign approval is refused before anything reaches the browser',async()=>{
  const f=await setup(),context=await browserContext(f),{waiting}=await readWaiting(f,context);
  // Not an approval this phone read, or a context token passed as one.
  for(const approval of [crypto.randomUUID(),context,'not-a-token'])await expect(f.consumers.prepare(f.principal,'mobile-browser','effect',{kind:'browser',op:'approve',context,approval})).rejects.toThrow('대상');
  await expect(f.consumers.prepare(f.principal,'mobile-browser','effect',{kind:'browser',op:'approve',context,approval:waiting!.approval,requestId:'ai_pay_request_1'})).rejects.toThrow();
  // The lease the phone read ended (takeover, new epoch): the prepared approval no longer runs.
  const prepared=await f.consumers.prepare(f.principal,'mobile-browser','effect',{kind:'browser',op:'approve',context,approval:waiting!.approval});
  f.state.allowed=false;await expect(prepared.run(f.guard())).rejects.toThrow();
  // Consent withdrawn between prepare and run: nothing is approved.
  f.state.allowed=true;f.state.live=false;await expect(prepared.run(f.guard())).rejects.toThrow();
  expect(f.state.approvals).toHaveLength(0);
});
test('an approval whose outcome was lost is only ever read back as unknown, never approved again',async()=>{
  const f=await setup(),context=await browserContext(f),{waiting}=await readWaiting(f,context);
  const prepared=await f.consumers.prepare(f.principal,'mobile-browser','effect',{kind:'browser',op:'approve',context,approval:waiting!.approval});
  f.state.approveLost=true;await expect(prepared.run(f.guard())).rejects.toThrow('lost');expect(f.state.approvals).toHaveLength(1);
  f.state.approveLost=false;expect(await prepared.run(f.guard())).toEqual({outcome:'unknown'});expect(f.state.approvals).toHaveLength(1);
  expect(await f.consumers.readReceipt!(f.principal,'mobile-browser',prepared.scope,fixture.effect.operationId,fixture.effect.createdAt)).toEqual({state:'unknown'});
});
test('「직접 하기」 from the phone ends the AI lease once, under the browser consent; withdrawal stops it',async()=>{
  const f=await setup(),context=await browserContext(f);
  const prepared=await f.consumers.prepare(f.principal,'mobile-browser','effect',{kind:'browser',op:'take',context});expect(f.state.takes).toBe(0);
  expect(await prepared.run(f.guard())).toEqual({outcome:'taken'});expect(await prepared.run(f.guard())).toEqual({outcome:'taken'});expect(f.state.takes).toBe(1);
  const second=await f.consumers.prepare(f.principal,'mobile-browser','effect',{kind:'browser',op:'take',context});
  f.state.live=false;await expect(second.run(f.guard(nthOperationId(9)))).rejects.toThrow();expect(f.state.takes).toBe(1);
});
test('repeated pauses keep one approval per browser workspace: more than 256 pauses never fill the shared map',async()=>{
  const f=await setup(),context=await browserContext(f);
  let first:string|null=null,last:string|null=null;
  for(let i=0;i<300;i++){
    f.state.waiting={waiting:{reason:'confirm',note:'결제하기',site:'',approve:{requestId:`ai_pay_request_${i}`,observationId:`obs-${i}`,kind:'payment'}},dialog:null,site:'https://shop.test'};
    const read=await readWaiting(f,context);last=read.waiting!.approval;first??=last;
  }
  // Older approvals are gone (refused as a changed target); the latest one still allows exactly its pause.
  await expect(f.consumers.prepare(f.principal,'mobile-browser','effect',{kind:'browser',op:'approve',context,approval:first})).rejects.toThrow('대상');
  const prepared=await f.consumers.prepare(f.principal,'mobile-browser','effect',{kind:'browser',op:'approve',context,approval:last});
  expect(await prepared.run(f.guard())).toEqual({outcome:'approved'});
  expect(f.state.approvals).toEqual([{w:'fixture-workspace',e:3,requestId:'ai_pay_request_299',observationId:'obs-299'}]);
  // Nothing left to allow forgets the last approval too; other purposes still mint their targets.
  f.state.waiting={waiting:null,dialog:null,site:'https://shop.test'};expect((await readWaiting(f,context)).waiting).toBeNull();
  await expect(f.consumers.prepare(f.principal,'mobile-browser','effect',{kind:'browser',op:'approve',context,approval:last})).rejects.toThrow('대상');
  const settings=await f.consumers.prepare(f.principal,'mobile-agent-settings','query',{kind:'agent-settings',op:'contexts'});
  await expect(settings.run(f.guard())).resolves.toBeDefined();
});

/** A fake CDP page with a gated 결제하기 button, for the real WorkroomBrowserHost behind the consumers. */
class FakePage implements BrowserCdp{
  events=new Set<(m:string,p:any,s?:string)=>void>();calls:{method:string;params:any}[]=[];observes=0;
  async send(method:string,params:any={}){this.calls.push({method,params});
    if(method==='Target.getTargets')return {targetInfos:[{targetId:'page_test',type:'page',title:'Shop',url:'https://shop.test/cart'}]};
    if(method==='Target.attachToTarget')return {sessionId:'cdp-session'};if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'frame_test'}}};
    if(method==='Page.createIsolatedWorld')return {executionContextId:42};
    if(method==='Runtime.evaluate'){if(String(params.expression).includes('const elements=[]')){this.observes++;return {result:{value:JSON.stringify({url:'https://shop.test/cart',title:'Shop',text:'Cart',elements:[{selector:'#pay',role:'button',name:'결제하기'},{selector:'#next',role:'button',name:'다음'}]})}};}return {result:{value:true}};}
    return {};}
  onEvent(fn:(m:string,p:any,s?:string)=>void){this.events.add(fn);return()=>{this.events.delete(fn);};}onClose(){}close(){}
  clicks(){return this.calls.filter(c=>c.method==='Runtime.evaluate'&&String(c.params.expression).includes('.click()')).length;}
}
test('the phone flow on the real browser host: contexts → observe → waiting → approve → the AI resend clicks exactly once',async()=>{
  const page=new FakePage(),host=new WorkroomBrowserHost({runningSession:()=>({targetId:'fixture-target'}),connect:async()=>page});
  const c=await host.perform({operation:'connect-owned',sessionId:'fixture-session',targetId:'fixture-target',pageId:'page_test'});if(!c.success||!c.workspace)throw Error('connect');
  const ready=await host.perform({operation:'resume',workspaceId:c.workspace.id});if(!ready.success||!ready.workspace)throw Error('resume');
  const g=await host.perform({operation:'grant',workspaceId:c.workspace.id});if(!g.success)throw Error('grant');
  const f=await setup({browser:host}),context=await browserContext(f);
  const request={workspaceId:c.workspace.id,grant:g.grant!,epoch:ready.workspace.epoch,observationId:ready.workspace.observation!.id,operation:'click',selector:'#pay',requestId:'ai_pay_real_1'};
  await expect(host.agent(request)).rejects.toMatchObject({code:'needs-confirmation'});
  const observe=async()=>(await (await f.consumers.prepare(f.principal,'mobile-browser','query',{kind:'browser',op:'observe',context})).run(f.guard())) as {observation:{id:string}|null};
  // 「현재 페이지 확인」 reads first, exactly as the phone does, and must not replace what the pause names.
  const before=page.observes;expect((await observe()).observation?.id).toBe(request.observationId);expect(page.observes).toBe(before);
  const read=await readWaiting(f,context);expect(read.waiting).toMatchObject({reason:'confirm',action:'payment'});
  expect(JSON.stringify(read)).not.toContain('ai_pay_real_1');
  const approved=await (await f.consumers.prepare(f.principal,'mobile-browser','effect',{kind:'browser',op:'approve',context,approval:read.waiting!.approval})).run(f.guard());
  expect(approved).toEqual({outcome:'approved'});expect(page.clicks()).toBe(0);
  // The phone looks again after 허용 (observe → waiting): still the same observation, and nothing left to allow.
  expect((await observe()).observation?.id).toBe(request.observationId);expect((await readWaiting(f,context)).waiting).toBeNull();
  const done=await host.agent(request);expect(done.success&&done.workspace?.receipt).toEqual({id:'ai_pay_real_1',state:'completed'});expect(page.clicks()).toBe(1);
  // Once the pause is spent, the phone's look reads the page afresh again.
  await observe();expect(page.observes).toBeGreaterThan(before);expect(page.clicks()).toBe(1);
});
