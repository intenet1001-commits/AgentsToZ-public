import {PGlite} from '@electric-sql/pglite';
import {expect,test} from 'bun:test';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AgentDialogueHost} from '../src/agentDialogueHost';
import {AGENT_DIALOGUE_SQL} from '../src/agentDialogueSql';
import {USER_PROFILE_COMMUNITY_SQL} from '../src/userProfileCommunitySql';
import {MIGRATION_SQL} from '../src/schemaSql';
import {ceoProfileReference,UserProfileHost,type UserProfileRegisteredProject} from '../src/userProfileHost';
import {UserProfileError,type UserProfileEntry} from '../src/userProfileContract';
import {OpsRequestHost} from '../src/opsRequestHost';
import {OpsRequestStore} from '../src/opsRequestStore';
import {createOpsRequestDispatch} from '../src/opsRequestDispatch';
import {createCommunityControlExecutor} from '../src/agentDialogueControl';
import {OPS_FANOUT_HEADER} from '../src/opsRequestFanout';
import {aiInitialPromptError} from '../src/aiInitialPrompt';

const source={target:'ops'} as const;
const project={projectId:'project-registered',memoryId:randomUUID(),name:'등록 프로젝트'};
const entry=(title:string,body:string,overrides:Partial<UserProfileEntry>={}):UserProfileEntry=>({
  id:randomUUID(),title,body,scope:'all-projects',projectMemoryId:null,state:'active',
  updatedAt:'2026-11-15T00:00:00.000Z',origin:'user-confirmed',...overrides,
});
const keyProvider={read:async()=>Buffer.alloc(32,47),create:async()=>Buffer.alloc(32,47)};
const profileSave=(expectedRevision:string, entries:UserProfileEntry[])=>({
  operation:'community-save',confirmed:true,expectedRevision,entries,
});
async function snapshot(host:UserProfileHost){
  const result=await host.perform({operation:'community-read'});
  if(!('profile' in result)||!result.profile)throw Error('No CEO profile');
  return result.profile;
}

test('fresh installs and upgrades use the same additive CEO migration',()=>{
  const migration=readFileSync(join(import.meta.dir,'../supabase/migrations/20261115032619_ceo_profile_community.sql'),'utf8');
  expect(USER_PROFILE_COMMUNITY_SQL.trim()).toBe(migration.trim());
  expect(MIGRATION_SQL).toContain(USER_PROFILE_COMMUNITY_SQL);
});

async function withCommunity(assertions:(community:Awaited<ReturnType<typeof createCommunity>>)=>Promise<void>){
  const db=new PGlite(),root=mkdtempSync(join(tmpdir(),'atz-ceo-profile-'));
  try{await assertions(await createCommunity(db,root));}
  finally{await db.close();rmSync(root,{recursive:true,force:true});}
}

async function createCommunity(db:PGlite,root:string){
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create function auth.role() returns text language sql stable
    as $$select current_setting('request.jwt.claim.role',true)$$;
    set request.jwt.claim.role='service_role';`);
  await db.exec(AGENT_DIALOGUE_SQL);
  await db.exec(USER_PROFILE_COMMUNITY_SQL);
  const rpc=async(operation:string,profileId:string,deviceId:string,secret:string,args:Record<string,unknown>)=>{
    const isProfile=operation.startsWith('profile-');
    return db.transaction(async tx=>{
      await tx.exec('set local role service_role');
      try{
        const reply=await tx.query<{result:Record<string,unknown>}>(
          `select public.${isProfile?'portmgr_user_profile_call':'portmgr_agent_dialogue_call'}($1,$2,$3,$4,$5::jsonb) as result`,
          [isProfile?operation.slice('profile-'.length):operation,profileId,deviceId,secret,JSON.stringify(args)]);
        return reply.rows[0]!.result;
      }catch(error){
        if(isProfile&&error instanceof Error&&/^USER_PROFILE_[A-Z_]+$/.test(error.message))throw new UserProfileError(error.message);
        throw error;
      }
    });
  };
  const profileId=randomUUID();
  const device=async(name:string,registry:UserProfileRegisteredProject[]=[],owner=profileId,beforeJoin?:(host:UserProfileHost)=>Promise<void>)=>{
    const deviceId=randomUUID(),dir=join(root,deviceId),secret=deviceId.padEnd(44,'x');
    const dialogue=new AgentDialogueHost({appDataDir:dir,identity:()=>({profileId:owner,deviceId}),secret:async()=>secret,
      resolveTarget:async()=>({kind:'ops',displayName:name}),registeredProjectIds:async()=>new Set(registry.map(row=>row.projectId)),rpc});
    const host=new UserProfileHost({appDataDir:dir,keyProvider,registeredProjects:async()=>registry,
      community:(operation,args)=>dialogue.userProfileCommunity(operation,args)});
    const profileRef=ceoProfileReference(owner);
    // Outside a community the CEO profile is this Mac's own; there is nothing to set up.
    expect(await host.perform({operation:'community-status'})).toEqual({ceoState:'local'});
    await beforeJoin?.(host);
    const {endpointId}=await dialogue.enable(source,true);
    const joined=await dialogue.uiCommunity(source,'join');
    const consented=async()=>(await db.query<{n:number}>(
      'select count(*)::int as n from public.portmgr_user_profile_consents where device_id=$1',[deviceId])).rows[0]!.n>0;
    return {host,dialogue,deviceId,endpointId,name,dir,profileRef,secret,owner,roomId:joined.roomId,consented};
  };
  return {db,device,rpc};
}

test('a Mac outside a community keeps its own CEO profile, separate from 내 프로필, read by its OPS',()=>withCommunity(async ({device})=>{
  const rule=entry('보고 방식','결과와 근거를 함께 알려 주세요.');
  const privateRule=entry('내 기기 전용 선호','기기 전용 규칙의 본문');
  const alone=await device('혼자 쓰는 Mac',[project],undefined,async host=>{
    await host.perform({operation:'save',confirmed:true,entries:[privateRule],expectedRevision:'0'});
    const view=await host.perform({operation:'community-read'});
    expect(view).toMatchObject({ceoState:'local',localPending:0,profile:{entries:[]}});
    const empty=await snapshot(host);
    const saved=await host.perform(profileSave(empty.revision,[rule]));
    expect(saved).toMatchObject({ceoState:'local',profile:{entries:[rule]}});
    // A stale draft is refused here exactly as in a community.
    await expect(host.perform(profileSave(empty.revision,[]))).rejects.toMatchObject({code:'USER_PROFILE_CONFLICT'});
    expect(await host.requireCeoProfile()).toEqual({state:'ready',storage:'local'});
    expect((await host.recallCeoProfile('보고')).entries).toEqual([rule]);
    // A connection bound to one community's CEO cannot be served by a Mac outside it.
    await expect(host.recallCeoProfile(undefined,undefined,'a'.repeat(64))).rejects.toMatchObject({code:'USER_PROFILE_COMMUNITY_REQUIRED'});
    await expect(host.requireCeoProfile('a'.repeat(64))).rejects.toMatchObject({code:'USER_PROFILE_COMMUNITY_REQUIRED'});
    // The separate operations of the old opt-in are gone; nothing remains to switch on or off.
    for(const operation of ['community-enable','community-disable'])
      await expect(host.perform({operation,profileRef:'a'.repeat(64)})).rejects.toMatchObject({code:'USER_PROFILE_INVALID_INPUT'});
    expect((await host.perform({operation:'read'})).profile?.entries).toEqual([privateRule]);
  });
  expect(alone.roomId).toBeString();
}),30_000);

test('joining a community shares one CEO profile on every device without an opt-in, and carries this Mac\'s rules once',()=>withCommunity(async ({db,device,rpc})=>{
  const earlier=entry('혼자 쓰던 기준','이 Mac에서 먼저 적은 기준입니다.');
  const home=await device('집 Mac',[project],undefined,async host=>{
    await host.perform(profileSave((await snapshot(host)).revision,[earlier]));
  });
  const office=await device('회사 Mac'), other=await device('다른 커뮤니티',[],randomUUID());
  expect(await home.consented()).toBe(false);
  // Opening the profile is all it takes: the joined device is enrolled and reads the shared profile.
  expect(await home.host.perform({operation:'community-status'})).toEqual({ceoState:'shared',profileRef:home.profileRef});
  expect(await home.consented()).toBe(true);
  const homeView=await home.host.perform({operation:'community-read'});
  expect(homeView).toMatchObject({ceoState:'shared',localPending:1,profile:{entries:[]}});
  const adopted=await home.host.perform({operation:'community-adopt-local',expectedRevision:homeView.profile!.revision});
  expect(adopted).toMatchObject({ceoState:'shared',localPending:0,profile:{entries:[earlier]}});
  const again=await home.host.perform({operation:'community-adopt-local',expectedRevision:adopted.profile!.revision});
  expect(again.profile!.entries).toEqual([earlier]);
  expect(await home.host.perform({operation:'community-read'})).toMatchObject({localPending:0});

  const global=entry('배포 확인','배포 전에 결과와 근거를 함께 알려 주세요.',{ruleKey:'release-evidence'});
  const specific=entry('프로젝트 배포 기준','이 프로젝트는 UI 녹화까지 확인합니다.',{
    scope:'project',projectMemoryId:project.memoryId,ruleKey:global.ruleKey,
  });
  const inactive=entry('보관된 기준','적용 금지',{state:'inactive'});
  const expired=entry('종료된 기준','적용 기간 종료',{expiresAt:'2000-01-01T00:00:00.000Z'});
  await home.host.perform(profileSave((await snapshot(home.host)).revision,[earlier,global,specific,inactive,expired]));
  const status=await rpc('profile-status',home.owner,home.deviceId,home.secret,{expectedRoomId:home.roomId,sourceEndpointId:home.endpointId});
  expect(status.enabled).toBe(true);
  expect(status).not.toHaveProperty('profile');
  // The other Mac never opened the editor: its OPS reads the same rules on the first request.
  expect(await office.consented()).toBe(false);
  const onOtherMac=await office.host.recallCeoProfile('다른 키워드',undefined,home.profileRef);
  expect(onOtherMac.entries).toEqual([earlier,global]);
  expect(await office.consented()).toBe(true);
  expect(await home.host.recallCeoProfile('배포',project.projectId)).toMatchObject({entries:[specific,earlier]});
  await expect(office.host.recallCeoProfile(undefined,project.projectId)).rejects.toMatchObject({code:'USER_PROFILE_SCOPE_UNAVAILABLE'});
  await expect(other.host.requireCeoProfile(home.profileRef)).rejects.toMatchObject({code:'USER_PROFILE_COMMUNITY_MISMATCH'});
  await expect(other.host.recallCeoProfile(undefined,undefined,home.profileRef)).rejects.toMatchObject({code:'USER_PROFILE_COMMUNITY_MISMATCH'});
  expect((await other.host.recallCeoProfile()).entries).toEqual([]);
  await expect(rpc('profile-context',home.owner,office.deviceId,office.secret,{expectedRoomId:home.roomId,sourceEndpointId:home.endpointId}))
    .rejects.toMatchObject({code:'USER_PROFILE_COMMUNITY_DENIED'});
  for(const role of ['anon','authenticated']){
    const permission=await db.query<{allowed:boolean}>(
      "select has_function_privilege($1,'public.portmgr_user_profile_call(text,text,text,text,jsonb)','execute') as allowed",[role]);
    expect(permission.rows[0]!.allowed).toBe(false);
  }

  const homeDraft=await snapshot(home.host), officeDraft=await snapshot(office.host);
  const optional=entry('점검 형식','기기별 증거를 표시합니다.');
  await office.host.perform(profileSave(officeDraft.revision,[...officeDraft.entries,optional]));
  await expect(home.host.perform(profileSave(homeDraft.revision,[global]))).rejects.toMatchObject({code:'USER_PROFILE_CONFLICT'});
  expect((await home.host.recallCeoProfile()).entries).toEqual([earlier,global,optional]);
  expect((await snapshot(home.host)).entries).toContainEqual(specific);
  const officeProject=await rpc('register-endpoint',office.owner,office.deviceId,office.secret,{
    kind:'project',portId:project.projectId,displayName:project.name,incarnationId:randomUUID(),
  });
  for(const action of ['community-join','community-leave']){
    await rpc(action,office.owner,office.deviceId,office.secret,{sourceEndpointId:officeProject.endpointId,requestId:randomUUID()});
  }
  await rpc('revoke-endpoint',office.owner,office.deviceId,office.secret,{endpointId:officeProject.endpointId});
  expect((await office.host.recallCeoProfile()).entries).toEqual([earlier,global,optional]);
  // Leaving still removes this device's access; rejoining restores it without a person, and an older draft is stale.
  const beforeLeave=await snapshot(office.host);
  await office.dialogue.uiCommunity(source,'leave');
  expect(await office.consented()).toBe(false);
  await office.dialogue.uiCommunity(source,'join');
  expect((await office.host.recallCeoProfile()).entries).toEqual([earlier,global,optional]);
  await expect(office.host.perform(profileSave(beforeLeave.revision,[global]))).rejects.toMatchObject({code:'USER_PROFILE_CONFLICT'});
  expect((await home.host.recallCeoProfile()).entries).toEqual([earlier,global,optional]);
}),30_000);

test('전체방 and device requests use fresh CEO rules at the receiver without changing their task text or transport',()=>withCommunity(async ({device})=>{
  const origin=await device('보내는 Mac'), one=await device('첫 Mac'), two=await device('둘째 Mac');
  const rule=entry('답변 방식','답변에 검증 버전과 근거를 적어 주세요.');
  const empty=await snapshot(one.host);
  await one.host.perform(profileSave(empty.revision,[rule]));
  const makeReceiver=(node:typeof one)=>{
    const launches:Array<{prompt:string;taskText:string}>=[];
    let failRead=false;
    let active=true;
    let revokeDuringRecall=false;
    const host=new OpsRequestHost({store:new OpsRequestStore(node.dir,keyProvider),binding:()=>({scope:node.deviceId,targetId:'ops',agent:'claude'}),
      peerActive:async()=>active,ceoProfile:async query=>{
        if(revokeDuringRecall)active=false;
        if(failRead)throw new UserProfileError('USER_PROFILE_COMMUNITY_UNAVAILABLE');
        return node.host.recallCeoProfile(query);
      },
      start:async input=>{
        launches.push(input);
        return {id:randomUUID(),targetId:input.targetId,agent:input.agent,state:'running',createdAt:new Date().toISOString(),exitCode:null,cols:100,rows:28};
      },
      inspect:async()=>({state:'exited',awaitingAnswer:false}),
    });
    const execute=createCommunityControlExecutor({terminal:async()=>{throw Error('Not used');},workspace:async()=>({}),
      projects:async()=>({projects:[],opsTargetId:'ops',deviceName:node.name}),
      opsRequest:(request,from)=>host.receive(request,{...from,endpointId:from.endpointId!})});
    return {...node,host,execute,launches,setOffline:()=>{failRead=true;},
      revokeCallerDuringRecall:()=>{revokeDuringRecall=true;},restoreCaller:()=>{active=true;}};
  };
  const peers=[makeReceiver(one),makeReceiver(two)];
  const wire:Array<Record<string,unknown>>=[];
  const dispatch=createOpsRequestDispatch({host:{complete:async()=>{throw Error('Not used');}},
    devices:async()=>({inside:true,devices:peers.map(peer=>({
      endpointId:peer.endpointId,deviceId:peer.deviceId,displayName:peer.name,kind:'ops' as const,
      lastSeenAt:new Date().toISOString(),platform:'darwin' as const,
    }))}),
    call:async(endpointId,request)=>{
      wire.push(request);
      const peer=peers.find(node=>node.endpointId===endpointId)!;
      return {ok:true,body:await peer.execute(request,{endpointId:origin.endpointId,deviceId:origin.deviceId,name:origin.name})};
    },
  });
  const question='최근에 확인한 버전은?';
  const submitted=await dispatch({operation:'ask',fanoutId:randomUUID(),question});
  expect(submitted.devices).toHaveLength(2);
  await Promise.all(peers.map(peer=>peer.host.tick()));
  for(const peer of peers){
    expect(peer.launches[0]?.prompt).toContain(rule.body);
    expect(peer.launches[0]?.taskText).toBe(OPS_FANOUT_HEADER+question);
  }
  const changed={...rule,body:'검증 날짜와 기준 브랜치를 적어 주세요.'};
  await two.host.perform(profileSave((await snapshot(two.host)).revision,[changed]));
  await peers[0]!.host.tick(); // Observe the exited first worker.
  const text='a'.repeat(9_950)+' 알려 줘';
  await dispatch({operation:'submit',requestId:randomUUID(),endpointId:one.endpointId,text});
  await peers[0]!.host.tick();
  expect(peers[0]!.launches[1]?.prompt).toContain(changed.body);
  expect(peers[0]!.launches[1]?.taskText).toBe(text);
  expect(aiInitialPromptError(peers[0]!.launches[1]?.prompt)).toBeNull();
  await peers[1]!.host.tick();
  peers[1]!.setOffline();
  await dispatch({operation:'submit',requestId:randomUUID(),endpointId:two.endpointId,text:'최신 상태'});
  await peers[1]!.host.tick();
  expect(peers[1]!.launches[1]?.prompt).toContain('CEO 프로필을 확인하지 못했습니다');
  expect(peers[1]!.launches[1]?.prompt).not.toContain(changed.body);
  expect(JSON.stringify(wire)).not.toContain(rule.body);
  expect(JSON.stringify(wire)).not.toContain(changed.body);
  await peers[0]!.host.tick();
  const requestId=randomUUID();
  peers[0]!.revokeCallerDuringRecall();
  await dispatch({operation:'submit',requestId,endpointId:one.endpointId,text:'권한이 바뀌는 요청'});
  await peers[0]!.host.tick();
  expect(peers[0]!.launches).toHaveLength(2);
  peers[0]!.restoreCaller();
  const status=await dispatch({operation:'status',requestId,endpointId:one.endpointId});
  expect(status.receipt).toMatchObject({state:'failed',message:expect.stringContaining('작업을 시작하지 않았습니다')});
}),30_000);
