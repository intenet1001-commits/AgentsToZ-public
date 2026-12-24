import {describe,test,expect} from 'bun:test';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,utimesSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {RemoteTeamError,RemoteTeamHost,RemoteTeamStore,type RemoteTeamScope} from '../src/remoteTeamHost';
import {RemoteTeamClient} from '../src/remoteTeamClient';
import {findProjectDevices} from '../src/remoteTeamProjectSearch';
import {parseRemoteTeamRequest,parseRemoteTeamResponse,parseTeamMemberWithRemote,type RemoteTeamRef,type RemoteTeamResponse} from '../src/remoteTeamProtocol';
import {WorkroomTeamService,WorkroomTeamStore,parseWorkroomTeamRequest,type WorkroomTeamHost,type TeamEffectGuard} from '../src/workroomTeam';
import {createWorkroomTeamHost} from '../src/workroomTeamHost';
import {runTeamMemberOperation} from '../src/workroomTeamMemberOperation';
import {teamPanelView} from '../src/workroomTeamPanel';
import {workroomScreenInputBlock} from '../src/workroomRouteDelivery';
import {agentsToZUseMcpActionForTool,AGENTSTOZ_USE_MCP_TOOLS} from '../agentstoz-use-mcp-server';
import {agentstozMcpAgentChoice} from '../src/agentstozMcpAgentChoice';
import {COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED,COMMUNITY_COMPONENT_NOT_PERMITTED} from '../src/communityComponentIdentity';

const sender=randomUUID(),receiver=randomUUID(),senderEndpoint=randomUUID(),receiverEndpoint=randomUUID();
const from={deviceId:sender,name:'sender',endpointId:senderEndpoint};
const target={deviceId:receiver,endpointId:receiverEndpoint,projectId:'project-a'};
const baseCommit='a'.repeat(40);
const create={kind:'team' as const,version:1 as const,targetDeviceId:receiver,op:'create' as const,requestId:'original-create-01',projectId:'project-a',title:'Remote test',goal:'Complete a fixture-only task',member:{agent:'codex' as const,task:'Implement the fixture',surface:undefined}};
function localHost(){
  const starts:unknown[]=[],inputs:unknown[]=[],closes:string[]=[],worktrees:string[]=[],removed:string[]=[],sessions=new Set<string>();
  let beforeWorktree:()=>Promise<void>=async()=>{};
  const host:WorkroomTeamHost={
    resolveProject:async id=>({projectId:id,projectName:'Receiver project',canonicalPath:'/receiver/project'}),
    primary:async path=>({path,base:path,head:baseCommit,branch:'main',trackedChanges:[],untracked:0}),
    addWorktree:async(_root,path)=>{worktrees.push(path);await beforeWorktree();},worktreeTargetId:(_id,path)=>'worktree-'+path.split('/').pop(),
    start:async input=>{await input.guard?.beforeEffect();if(input.guard&&!input.guard.active())throw Error('revoked');starts.push(input);const sessionId='fixture-session-'+starts.length;sessions.add(sessionId);return{sessionId};},
    session:id=>({state:sessions.has(id)?'running':'exited',lastOutputAt:null}),sessionForTarget:async()=>null,attachable:async()=>null,
    instruct:async input=>{await input.guard?.beforeEffect();if(input.guard&&!input.guard.active())throw Error('revoked');inputs.push(input);return'written';},
    close:async id=>{closes.push(id);sessions.delete(id);},branchGit:async()=>null,removeWorktree:async(_root,path)=>{removed.push(path);return'removed';},deleteMergedBranch:async()=> 'deleted',
  };
  return{host,starts,inputs,closes,worktrees,removed,pause: (f:()=>Promise<void>)=>{beforeWorktree=f;}};
}
function fixture(store=RemoteTeamStore.memory(),teamStore=new WorkroomTeamStore(null),awaitingLocalInput?:()=>Promise<boolean>){
  const machine=localHost(),service=new WorkroomTeamService(machine.host,teamStore),scopeState={enabled:true,grantScope:'community-one',projectIdentity:'same-registered-inode',registered:true};
  const host=new RemoteTeamHost({store,service:()=>service,awaitingLocalInput,projects:async()=>scopeState.registered?[{projectId:'project-a',name:'A',identity:scopeState.projectIdentity,isCurrent:()=>scopeState.registered}]:[],
    authorize:async peer=>{if(!scopeState.enabled)throw new RemoteTeamError('REMOTE_TEAMS_CONSENT_REQUIRED','native current consent refused');return{subject:peer?`${peer.deviceId}:${peer.endpointId}`:'self',grantScope:scopeState.grantScope,deviceId:receiver,endpointId:receiverEndpoint,active:()=>scopeState.enabled} satisfies RemoteTeamScope;}});
  const allow=()=>host.manage({operation:'set-permissions',expectedRevision:store.revision(),projectIds:['project-a']});
  const dispatch=(request:unknown)=>host.dispatch(request,from,randomUUID());
  return{store,service,host,machine,scopeState,allow,dispatch};
}
const request=()=>({...create,member:{agent:'codex',task:'Implement the fixture'}});
function resultRef(result:RemoteTeamResponse):RemoteTeamRef{if(result.outcome!=='settled')throw Error('expected settled');return result.status.ref;}

describe('receiver project permission and durable remote execution',()=>{
  test('defaults to none; only Main management can select projects with CAS',async()=>{
    const f=fixture();expect((await f.host.permissions()).projects[0]?.allowed).toBe(false);
    await expect(f.dispatch(request())).rejects.toThrow('먼저 허용');expect(f.machine.starts).toHaveLength(0);
    await expect(f.dispatch({kind:'team',version:1,targetDeviceId:receiver,op:'set-permissions',projectIds:['project-a']})).rejects.toThrow();
    await f.allow();expect((await f.host.permissions()).projects[0]?.allowed).toBe(true);
    await expect(f.host.manage({operation:'set-permissions',expectedRevision:0,projectIds:[]})).rejects.toThrow('바뀌었습니다');
    expect((await f.dispatch(request())).result.outcome).toBe('settled');expect(f.machine.starts).toHaveLength(1);f.store.close();
  });
  test('same original ID replays; changed body and a different sender cannot drive the owned reference',async()=>{
    const f=fixture();await f.allow();const first=(await f.dispatch(request())).result,ref=resultRef(first);
    expect((await f.dispatch(request())).result).toEqual(first);expect(f.machine.starts).toHaveLength(1);
    await expect(f.dispatch({...request(),goal:'different'})).rejects.toThrow('내용이 바뀌었습니다');
    await expect(f.host.dispatch({kind:'team',version:1,targetDeviceId:receiver,op:'status',ref},{...from,endpointId:randomUUID()},randomUUID())).rejects.toThrow('아닙니다');
    expect(Object.keys(ref).sort()).toEqual(['kind','remoteRef','deviceId','endpointId','generation','projectId'].sort());
    expect(JSON.stringify(first)).not.toContain('/receiver');expect(JSON.stringify(first)).not.toContain('sessionId');f.store.close();
  });
  test('recipient device, ref generation, project identity and enrollment scope are exact',async()=>{
    const f=fixture();await f.allow();await expect(f.dispatch({...request(),targetDeviceId:randomUUID()})).rejects.toThrow('다릅니다');
    const ref=resultRef((await f.dispatch(request())).result);
    await expect(f.dispatch({kind:'team',version:1,targetDeviceId:receiver,op:'status',ref:{...ref,generation:randomUUID()}})).rejects.toThrow('아닙니다');
    f.scopeState.projectIdentity='new-inode';await expect(f.dispatch({kind:'team',version:1,targetDeviceId:receiver,op:'status',ref})).rejects.toThrow('먼저 허용');
    f.scopeState.projectIdentity='same-registered-inode';f.scopeState.grantScope='another-community';expect((await f.host.permissions()).projects[0]?.allowed).toBe(false);
    await expect(f.dispatch({...request(),requestId:'new-community-request'})).rejects.toThrow('먼저 허용');expect(f.machine.starts).toHaveLength(1);f.store.close();
  });
  // 2026-11-04: the project list was disabled and showed 「0개 선택」 whenever the common consent could not be read — even
  // when allowances were stored. Missing and unreadable consent are now said apart, with the stored count, and the
  // allowances themselves are still only ever written through the checked Save.
  test('the permissions read tells a missing consent from an unreadable one and says what is stored either way',async()=>{
    const f=fixture();await f.allow();
    const active=await f.host.permissions();
    expect(active).toMatchObject({configured:true,consent:'active',storedAllowed:1});expect(active.projects[0]?.allowed).toBe(true);
    f.scopeState.enabled=false;
    const missing=await f.host.permissions();
    expect(missing).toMatchObject({configured:false,consent:'missing',storedAllowed:1});expect(missing.projects[0]?.allowed).toBe(false);
    const unreadable=new RemoteTeamHost({store:f.store,service:()=>f.service,projects:async()=>[{projectId:'project-a',name:'A',identity:'same-registered-inode'}],authorize:async()=>{throw Error('native status timed out');}});
    expect(await unreadable.permissions()).toMatchObject({configured:false,consent:'unknown',storedAllowed:1});
    // What the native identity says in so many words is a definitive answer: not enrolled, or not permitted for Teams.
    const said=(message:string)=>new RemoteTeamHost({store:f.store,service:()=>f.service,projects:async()=>[],authorize:async()=>{throw Error(message);}}).permissions();
    expect(await said(COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED)).toMatchObject({consent:'missing'});
    expect(await said(COMMUNITY_COMPONENT_NOT_PERMITTED)).toMatchObject({consent:'missing'});
    for(const transport of ['native component refused','verified Main required','fetch failed'])expect(await said(transport)).toMatchObject({consent:'unknown'});
    // The same answers after the Teams community gate named them (remoteTeamsCommunityGate.ts): a refusal still shows the
    // registration step, and a turned-off connection now does too; a gate that could not be read stays unknown.
    const gate=(code:string)=>new RemoteTeamHost({store:f.store,service:()=>f.service,projects:async()=>[],authorize:async()=>{throw new RemoteTeamError(code,'named gate');}}).permissions();
    for(const refused of ['COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED','COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED','COMMUNITY_COMPONENT_NOT_AUTHORIZED','COMMUNITY_COMPONENT_LOCAL_OFF'])
      expect(await gate(refused)).toMatchObject({consent:'missing'});
    for(const unread of ['COMMUNITY_COMPONENT_MAIN_UNVERIFIED','COMMUNITY_COMPONENT_REFUSED','COMMUNITY_COMPONENT_CONTEXT_INVALID','COMMUNITY_ACCESS_UNAVAILABLE','COMMUNITY_COMPONENT_DIRECTORY_UNAVAILABLE'])
      expect(await gate(unread)).toMatchObject({consent:'unknown'});
    const inactive=new RemoteTeamHost({store:f.store,service:()=>f.service,projects:async()=>[],authorize:async()=>({subject:'self',grantScope:'community-one',deviceId:receiver,endpointId:receiverEndpoint,active:()=>false})});
    expect(await inactive.permissions()).toMatchObject({configured:false,consent:'missing',storedAllowed:1});
    // The draft can be anything; only Save writes, and it still requires the consent.
    await expect(f.host.manage({operation:'set-permissions',expectedRevision:f.store.revision(),projectIds:[]})).rejects.toThrow('동의');
    expect(f.store.revision()).toBe(1);f.store.close();
  });
  test('permission withdrawal while worktree creation awaits blocks actual launch and keeps the checkout',async()=>{
    const f=fixture();await f.allow();let release!:()=>void,entered!:()=>void;const waiting=new Promise<void>(r=>{entered=r;});
    f.machine.pause(async()=>{entered();await new Promise<void>(r=>{release=r;});});
    const running=f.dispatch(request());await waiting;
    await f.host.manage({operation:'set-permissions',expectedRevision:f.store.revision(),projectIds:[]});release();
    const answer=await running;expect(answer.result.outcome).toBe('settled');expect(f.machine.starts).toHaveLength(0);expect(f.machine.worktrees).toHaveLength(1);expect(f.machine.removed).toHaveLength(0);f.store.close();
  });
  test('a starting Workroom does not block the original receipt or results of a different team on the receiver',async()=>{
    const f=fixture();
    const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
    let starting:ReturnType<typeof f.dispatch>|undefined;
    try{
      await f.allow();
      const finished=resultRef((await f.dispatch(request())).result);
      const oldTeam=f.service.store.all()[0]!;
      await f.service.report({op:'report',teamId:oldTeam.id,memberId:'m1',status:'done',summary:'완료한 원래 작업'},null);
      f.machine.pause(async()=>{entered.resolve();await release.promise;});
      const requestId='receiver-starting-request';
      starting=f.dispatch({...request(),requestId});
      await entered.promise;
      const read=Promise.all([
        f.dispatch({kind:'team',version:1,targetDeviceId:receiver,op:'receipt',requestId}),
        f.dispatch({kind:'team',version:1,targetDeviceId:receiver,op:'status',ref:finished}),
      ]);
      const answer=await Promise.race([read,Bun.sleep(650).then(()=>null)]);
      expect(answer).toMatchObject([
        {result:{outcome:'unknown',ref:{projectId:'project-a',deviceId:receiver}}},
        {result:{outcome:'settled',status:{state:'reported',report:{summary:'완료한 원래 작업'}}}},
      ]);
      release.resolve();
      const created=await starting;
      expect((await f.dispatch({kind:'team',version:1,targetDeviceId:receiver,op:'receipt',requestId})).result).toEqual(created.result);
      expect(f.machine.starts).toHaveLength(2);
    }finally{release.resolve();await starting?.catch(()=>undefined);f.store.close();}
  });
  test('instruction/cancel receipts never duplicate input and cancellation preserves worktrees and branches',async()=>{
    const f=fixture();await f.allow();const ref=resultRef((await f.dispatch(request())).result);
    const instruct={kind:'team',version:1,targetDeviceId:receiver,op:'instruct',requestId:'original-input-01',ref,text:'Refine fixture'};
    expect((await f.dispatch(instruct)).result).toEqual({outcome:'instructed',delivery:'verified'});await f.dispatch(instruct);expect(f.machine.inputs).toHaveLength(1);
    const cancel={kind:'team',version:1,targetDeviceId:receiver,op:'cancel',requestId:'original-cancel-01',ref};await f.dispatch(cancel);await f.dispatch(cancel);
    expect(f.machine.closes).toHaveLength(1);expect(f.machine.removed).toHaveLength(0);
    f.scopeState.enabled=false;await expect(f.dispatch({kind:'team',version:1,targetDeviceId:receiver,op:'status',ref})).rejects.toThrow();f.store.close();
  });
  test('an instruction refused before a write replays not-sent with the original request id',async()=>{
    const f=fixture();
    let attempts=0;
    f.machine.host.instruct=async()=>{attempts++;return 'not-sent';};
    await f.allow();
    const ref=resultRef((await f.dispatch(request())).result);
    const input={kind:'team',version:1,targetDeviceId:receiver,op:'instruct',requestId:'blocked-input-01',ref,text:'Refine fixture'};
    const refusal={outcome:'instructed',delivery:'not-sent'} as const;
    expect(parseRemoteTeamResponse((await f.dispatch(input)).result)).toEqual(refusal);
    expect((await f.dispatch(input)).result).toEqual(refusal);
    expect((await f.dispatch({kind:'team',version:1,targetDeviceId:receiver,op:'receipt',requestId:input.requestId})).result).toEqual(refusal);
    expect(attempts).toBe(1);
    expect(f.machine.inputs).toHaveLength(0);
    f.store.close();
  });
  test('restart keeps a started-but-unsettled receipt unknown instead of starting another AI',async()=>{
    // The Windows fixture uses the same inherited per-user ACL as the installed app.
    const root=process.platform==='win32'?process.env.APPDATA:join(import.meta.dir,'../.agentstoz/maintainer/manual/community-control-auth');
    if(!root)throw Error('The writable user app-data directory is required');
    mkdirSync(root,{recursive:true});const directory=mkdtempSync(join(root,'remote-fixture-'));
    try{let store=await RemoteTeamStore.open(join(directory,'ledger.sqlite'));const f=fixture(store);await f.allow();
      store.prepare(`${sender}:${senderEndpoint}`,'lost-create-id','precommitted-fingerprint');store.close();
      store=await RemoteTeamStore.open(join(directory,'ledger.sqlite'));const resumed=fixture(store);const answer=await resumed.dispatch({kind:'team',version:1,targetDeviceId:receiver,op:'receipt',requestId:'lost-create-id'});
      expect(answer.result).toEqual({outcome:'unknown'});expect(resumed.machine.starts).toHaveLength(0);store.close();
    }finally{rmSync(directory,{recursive:true,force:true});}
  },process.platform==='win32'?45_000:5_000);
});

describe('sender opaque proxy, authenticated dispatcher seam and existing Teams runtime',()=>{
  function channel(f:ReturnType<typeof fixture>){
    const answers=new Map<string,Record<string,unknown>>(),sent:Record<string,unknown>[]=[],fault={drop:false,before:false,statusOffline:false,statusDelayMs:0,legacyStatus:false,legacyBaseBinding:false};
    const transport={controlCall:async(endpoint:string,r:Record<string,unknown>,_timeout:number,options:{transportPurpose:'teams';onSent?:(r:{controlId:string;sourceEndpointId:string;targetDeviceId:string|null})=>void})=>{
      expect(endpoint).toBe(receiverEndpoint);expect(options.transportPurpose).toBe('teams');sent.push(r);if(r.op==='create'&&fault.before)throw Error('admission unknown');
      if(r.op==='projects'&&r.requireBaseBinding&&fault.legacyBaseBinding)return {ok:false};
      if(r.op==='status'){
        if(fault.statusOffline)throw Error('receiver offline');
        if(fault.statusDelayMs)await Bun.sleep(fault.statusDelayMs);
        if(fault.legacyStatus&&Object.hasOwn(r,'includeAttention'))return {ok:false};
      }
      const id=randomUUID();options.onSent?.({controlId:id,sourceEndpointId:senderEndpoint,targetDeviceId:receiver});
      const response={ok:true,body:await f.host.dispatch(r,from,id)};answers.set(id,response);if(r.op==='create'&&fault.drop){fault.drop=false;throw Error('reply lost');}return response;
    },controlResult:async(ids:readonly string[],source:string)=>{expect(source).toBe(senderEndpoint);return{results:ids.flatMap(controlId=>answers.has(controlId)?[{controlId,response:answers.get(controlId)!}]:[]),waiting:ids.filter(id=>!answers.has(id))};}};
    return{transport,sent,fault};
  }
  test('the MCP comparison reads only source readiness without a team, recipient ledger entry or launch',async()=>{
    const f=fixture(),c=channel(f),ledger=RemoteTeamStore.memory(),client=new RemoteTeamClient(ledger,c.transport);
    try {
      const peer={deviceId:receiver,endpointId:receiverEndpoint};
      const compareSource={projectId:'project-a',baseCommit};
      const action=agentsToZUseMcpActionForTool('agentstoz_use_team_remote_projects',{...peer,compareSource},'control-port');
      expect(parseWorkroomTeamRequest(action.team)).toEqual({op:'remote-projects',...peer,compareSource});
      await expect(client.checkSource(peer,compareSource)).rejects.toThrow();
      await f.allow();
      expect(await client.checkSource(peer,compareSource)).toEqual({baseMatches:true,clean:true});
      const primary=f.machine.host.primary;
      f.machine.host.primary=async(...args)=>({...await primary(...args),trackedChanges:['private-name']});
      expect(await client.checkSource(peer,{...compareSource,baseCommit:'b'.repeat(40)})).toEqual({baseMatches:false,clean:false});
      f.machine.host.primary=async()=>{throw Error('/private/secret-folder');};
      await expect(client.checkSource(peer,compareSource)).rejects.toThrow('Git 상태를 읽지 못했습니다');
      expect(c.sent.every(r=>r.op==='check-source')).toBe(true);
      expect(f.machine.starts).toHaveLength(0);
      expect(f.machine.worktrees).toHaveLength(0);
      expect(f.store.db.query('SELECT count(*) AS n FROM receipts').get()).toEqual({n:0});
      expect(ledger.db.query('SELECT count(*) AS n FROM client_calls').get()).toEqual({n:0});
      expect(()=>parseRemoteTeamResponse({outcome:'source',baseMatches:true,clean:true,head:baseCommit})).toThrow();
      expect(()=>parseRemoteTeamResponse({outcome:'source',baseMatches:'yes',clean:true})).toThrow();
      expect(()=>parseWorkroomTeamRequest({op:'remote-projects',...peer,compareSource:{...compareSource,root:'/private'}})).toThrow();
    } finally {f.store.close();ledger.close();}
  });
  test('compares an actual registered Git checkout without refreshing its index or starting work',async()=>{
    const repository=mkdtempSync(join(tmpdir(),'teams-source-'));
    const git=(...args:string[])=>execFileSync('git',['-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd:repository,encoding:'utf8'}).trim();
    const f=fixture(),ledger=RemoteTeamStore.memory();
    try {
      git('init','--quiet');
      const tracked=join(repository,'tracked.txt');
      writeFileSync(tracked,'original');
      git('add','--','tracked.txt');
      git('commit','--quiet','-m','fixture');
      const expected=git('rev-parse','HEAD'),trees=git('worktree','list','--porcelain');
      const index=join(repository,'.git/index'),initialIndex=readFileSync(index);
      // The content still matches HEAD but the cached stat differs, so ordinary Git status can rewrite the index.
      utimesSync(tracked,new Date(1_000_000),new Date(1_000_000));
      writeFileSync(join(repository,'local-notes'),'untracked');
      const unexpected=()=>{throw Error('unexpected worktree or terminal operation');};
      const host=createWorkroomTeamHost({gitPath:'git',resolveProject:async projectId=>({projectId,projectName:'Fixture',canonicalPath:repository}),
        targetCwd:unexpected,ensureExclude:unexpected,seedConfig:unexpected,withLease:unexpected,
        terminal:{perform:unexpected,runningSession:unexpected,retiredSession:unexpected,sessionActivity:unexpected,wholeSubmissionSupported:unexpected,submitHostInstruction:unexpected}});
      f.machine.host.primary=host.primary;
      f.machine.host.resolveProject=host.resolveProject;
      await f.allow();
      const client=new RemoteTeamClient(ledger,channel(f).transport);
      const compare=(commit:string)=>client.checkSource({deviceId:receiver,endpointId:receiverEndpoint},{projectId:'project-a',baseCommit:commit});
      expect(await compare(expected)).toEqual({baseMatches:true,clean:true});
      expect(readFileSync(index).equals(initialIndex)).toBe(true);
      writeFileSync(tracked,'changed');
      expect(await compare(baseCommit)).toEqual({baseMatches:false,clean:false});
      expect(git('rev-parse','HEAD')).toBe(expected);
      expect(git('worktree','list','--porcelain')).toBe(trees);
      expect(readFileSync(index).equals(initialIndex)).toBe(true);
      git('config','filter.fixture.clean','cat');
      writeFileSync(join(repository,'.gitattributes'),'tracked.txt filter=fixture\n');
      await expect(compare(expected)).rejects.toThrow('Git 상태를 읽지 못했습니다');
      expect(f.machine.worktrees).toHaveLength(0);
      expect(f.machine.starts).toHaveLength(0);
    } finally {f.store.close();ledger.close();rmSync(repository,{recursive:true,force:true});}
  });
  test('rechecks the recipient grant after reading Git, and never probes an older receiver with a create',async()=>{
    const f=fixture();await f.allow();
    const c=channel(f),ledger=RemoteTeamStore.memory(),client=new RemoteTeamClient(ledger,c.transport);
    const peer={deviceId:receiver,endpointId:receiverEndpoint},source={projectId:'project-a',baseCommit};
    try {
      const primary=f.machine.host.primary;
      f.machine.host.primary=async(...args)=>{
        const state=await primary(...args);
        f.scopeState.enabled=false;
        return state;
      };
      await expect(client.checkSource(peer,source)).rejects.toThrow();
      f.scopeState.enabled=true;
      const original=c.transport.controlCall;
      c.transport.controlCall=async(...args)=>args[1].op==='check-source'?{ok:false}:original(...args);
      await expect(client.checkSource(peer,source)).rejects.toThrow('버전');
      expect(await client.projects(peer)).toEqual([{projectId:'project-a',name:'A'}]);
      c.transport.controlCall=async()=>({ok:true,body:{result:{outcome:'source',baseMatches:true,clean:true}}});
      await expect(client.checkSource(peer,source)).rejects.toThrow('선택한 기기');
      expect(f.machine.starts).toHaveLength(0);
    } finally {f.store.close();ledger.close();}
  });
  test('lost create reply resolves its original receipt; observe never repeats the launch',async()=>{
    const f=fixture();await f.allow();const c=channel(f),store=RemoteTeamStore.memory(),client=new RemoteTeamClient(store,c.transport);c.fault.drop=true;
    const started=await client.start({target,baseCommit,title:'Remote',goal:'Fixture',member:{agent:'codex',task:'Fixture'},requestId:'leader-original-01'});
    expect(started.state).toBe('unknown');expect((await client.observe(started.ref)).state).toBe('working');expect(f.machine.starts).toHaveLength(1);
    expect(c.sent.filter(r=>r.op==='create')).toHaveLength(1);
    await client.send(started.ref,'Next fixture','input-original-01');await client.send(started.ref,'Next fixture','input-original-01');expect(f.machine.inputs).toHaveLength(1);
    await client.close(started.ref);await client.close(started.ref);expect(f.machine.closes).toHaveLength(1);store.close();f.store.close();
  });
  test('an input acknowledgement must come from the selected device even after a client restart',async()=>{
    const f=fixture();await f.allow();const c=channel(f),store=RemoteTeamStore.memory();
    const unboundId=randomUUID();
    const inputCalls:Record<string,unknown>[]=[],unboundReads:string[]=[];
    const transport={
      controlCall:async(...args:Parameters<typeof c.transport.controlCall>)=>{
        const [,message,,options]=args;
        if(message.op!=='instruct')return c.transport.controlCall(...args);
        inputCalls.push(message);
        options.onSent?.({controlId:unboundId,sourceEndpointId:senderEndpoint,targetDeviceId:randomUUID()});
        return {ok:true,body:{result:{outcome:'instructed',delivery:'verified'}}};
      },
      controlResult:async(ids:readonly string[],source:string)=>{
        if(!ids.includes(unboundId))return c.transport.controlResult(ids,source);
        unboundReads.push(unboundId);
        return {results:[{controlId:unboundId,response:{ok:true,body:{result:{outcome:'instructed',delivery:'verified'}}}}],waiting:[]};
      },
    };
    try{
      const client=new RemoteTeamClient(store,transport);
      const started=await client.start({target,baseCommit,title:'Remote',goal:'Fixture',member:{agent:'codex',task:'Fixture'},requestId:'sender-binding-start'});
      expect(await client.send(started.ref,'Check fixture','sender-binding-input')).toEqual({delivery:'unknown'});
      const afterRestart=new RemoteTeamClient(store,transport);
      expect(await afterRestart.send(started.ref,'Check fixture','sender-binding-input')).toEqual({delivery:'unknown'});
      expect(unboundReads).toHaveLength(0);
      expect(inputCalls).toHaveLength(1);
      expect(c.sent.filter(message=>message.op==='receipt')).toContainEqual(expect.objectContaining({requestId:inputCalls[0]!.requestId}));
      expect(f.machine.inputs).toHaveLength(0);
    }finally{store.close();f.store.close();}
  });
  test('an existing sender ledger recovers a legacy input receipt from the selected receiver without repeating input',async()=>{
    const f=fixture();await f.allow();const c=channel(f),store=RemoteTeamStore.memory();
    try{
      const client=new RemoteTeamClient(store,c.transport);
      const started=await client.start({target,baseCommit,title:'Remote',goal:'Fixture',member:{agent:'codex',task:'Fixture'},requestId:'legacy-ledger-start'});
      expect(await client.send(started.ref,'Check fixture','legacy-ledger-input')).toEqual({delivery:'verified'});
      const originalInput=c.sent.find(message=>message.op==='instruct')!;
      store.db.exec('ALTER TABLE client_calls DROP COLUMN verifiedDevice');
      const afterRestart=new RemoteTeamClient(store,c.transport);
      expect(await afterRestart.send(started.ref,'Check fixture','legacy-ledger-input')).toEqual({delivery:'verified'});
      expect(c.sent.filter(message=>message.op==='receipt')).toEqual([expect.objectContaining({requestId:originalInput.requestId,targetDeviceId:target.deviceId})]);
      expect(c.sent.filter(message=>message.op==='instruct')).toHaveLength(1);
      expect(f.machine.inputs).toHaveLength(1);
    }finally{store.close();f.store.close();}
  });
  test('a device waiting for Teams preflight does not delay another device or its receipt',async()=>{
    const f=fixture();await f.allow();const channelToHealthy=channel(f),store=RemoteTeamStore.memory();
    const slowTarget={...target,deviceId:randomUUID(),endpointId:randomUUID()};
    const slowEntered=Promise.withResolvers<void>(),releaseSlow=Promise.withResolvers<void>();
    const client=new RemoteTeamClient(store,{
      ...channelToHealthy.transport,
      controlCall:async(endpoint,message,timeout,options)=>{
        if(endpoint!==slowTarget.endpointId)return channelToHealthy.transport.controlCall(endpoint,message,timeout,options);
        expect(message).toMatchObject({op:'projects',targetDeviceId:slowTarget.deviceId});
        slowEntered.resolve();await releaseSlow.promise;
        throw Error('device remained offline');
      },
    });
    const input={baseCommit,title:'Parallel team',goal:'Check two devices',member:{agent:'codex' as const,task:'Read fixture state'}};
    const slow=client.start({...input,target:slowTarget,requestId:'slow-peer-request'}).catch(error=>error);
    await slowEntered.promise;
    const healthy=client.start({...input,target,requestId:'healthy-peer-request'}).then(async started=>{
      const receiverTeam=f.service.store.all()[0]!;
      await f.service.report({op:'report',teamId:receiverTeam.id,memberId:'m1',status:'done',summary:'Healthy receiver result'},null);
      return {started,status:await client.observe(started.ref)};
    });
    let whileSlow;
    try{whileSlow=await Promise.race([healthy,Bun.sleep(750).then(()=>null)]);}
    finally{releaseSlow.resolve();await Promise.allSettled([slow,healthy]);}
    expect(await slow).toBeInstanceOf(Error);
    expect(whileSlow).toMatchObject({started:{delivery:'verified'},status:{state:'reported',delivery:'verified',report:{summary:'Healthy receiver result'}}});
    expect(f.machine.starts).toHaveLength(1);
    expect(channelToHealthy.sent.filter(message=>message.op==='create')).toHaveLength(1);
    store.close();f.store.close();
  });
  test('the leader can read an established team result on the receiver while another launch waits there',async()=>{
    const f=fixture();await f.allow();
    const c=channel(f),store=RemoteTeamStore.memory(),client=new RemoteTeamClient(store,c.transport);
    const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
    let starting:ReturnType<typeof client.start>|undefined;
    try{
      const input={target,baseCommit,title:'Team',goal:'Fixture',member:{agent:'codex' as const,task:'Fixture'}};
      const first=await client.start({...input,requestId:'sender-existing-team'});
      const original=f.service.store.all()[0]!;
      await f.service.report({op:'report',teamId:original.id,memberId:'m1',status:'done',summary:'원래 기기 보고'},null);
      f.machine.pause(async()=>{entered.resolve();await release.promise;});
      starting=client.start({...input,requestId:'sender-second-team'});
      await entered.promise;
      const observed=await Promise.race([client.observe(first.ref),Bun.sleep(650).then(()=>null)]);
      expect(observed).toMatchObject({state:'reported',delivery:'verified',report:{summary:'원래 기기 보고'}});
      release.resolve();
      expect(await starting).toMatchObject({state:'working',delivery:'verified'});
      expect(f.machine.starts).toHaveLength(2);
      expect(c.sent.filter(row=>row.op==='create')).toHaveLength(2);
    }finally{release.resolve();await starting?.catch(()=>undefined);store.close();f.store.close();}
  });
  test('the original lost start reply recovers its report while another launch waits on the same receiver',async()=>{
    const f=fixture();await f.allow();
    const c=channel(f),store=RemoteTeamStore.memory();
    const client=new RemoteTeamClient(store,{
      ...c.transport,
      // The relay also lost the first response. The authenticated receiver still has the original numbered receipt.
      controlResult:async ids=>({results:[],waiting:[...ids]}),
    });
    const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
    let starting:ReturnType<typeof client.start>|undefined,observation:ReturnType<typeof client.observe>|undefined;
    try{
      const input={target,baseCommit,title:'Team',goal:'Fixture',member:{agent:'codex' as const,task:'Fixture'}};
      c.fault.drop=true;
      const first=await client.start({...input,requestId:'sender-lost-first-team'});
      expect(first).toMatchObject({state:'unknown',delivery:'unknown'});
      const originalId=c.sent.find(message=>message.op==='create')!.requestId;
      const original=f.service.store.all()[0]!;
      await f.service.report({op:'report',teamId:original.id,memberId:'m1',status:'done',summary:'지연된 원래 실행 결과'},null);
      f.machine.pause(async()=>{entered.resolve();await release.promise;});
      starting=client.start({...input,requestId:'sender-blocking-second-team'});
      await entered.promise;
      observation=client.observe(first.ref);
      const observed=await Promise.race([observation,Bun.sleep(650).then(()=>null)]);
      expect(observed).toMatchObject({state:'reported',delivery:'verified',report:{summary:'지연된 원래 실행 결과'}});
      expect(c.sent.filter(message=>message.op==='receipt')).toEqual([expect.objectContaining({requestId:originalId,targetDeviceId:target.deviceId})]);
      expect(c.sent.filter(message=>message.op==='create'&&message.requestId===originalId)).toHaveLength(1);
      release.resolve();
      expect(await starting).toMatchObject({state:'working',delivery:'verified'});
      expect(f.machine.starts).toHaveLength(2);
    }finally{release.resolve();await Promise.allSettled([starting,observation]);store.close();f.store.close();}
  });
  test('a late start reply cannot replace a generation already proved by the original receipt',async()=>{
    const f=fixture();await f.allow();
    const c=channel(f),store=RemoteTeamStore.memory();
    const reserved=Promise.withResolvers<RemoteTeamRef>(),entered=Promise.withResolvers<string>(),release=Promise.withResolvers<void>();
    const client=new RemoteTeamClient(store,{
      controlResult:async ids=>({results:[],waiting:[...ids]}),
      controlCall:async(endpoint,message,timeout,options)=>{
        const response=await c.transport.controlCall(endpoint,message,timeout,options);
        if(message.op!=='create')return response;
        if(!('body' in response))throw Error('fixture expected a create reply');
        const created=response.body.result;
        if(created.outcome!=='settled')throw Error('fixture expected a settled create');
        entered.resolve(created.status.ref.generation);await release.promise;
        return {ok:true,body:{result:{...created,status:{...created.status,ref:{...created.status.ref,generation:randomUUID()}}}}};
      },
    });
    const starting=client.start({target,baseCommit,title:'Team',goal:'Fixture',member:{agent:'codex',task:'Fixture'},requestId:'sender-delayed-start',onReserved:reserved.resolve});
    try{
      const [ref,generation]=await Promise.all([reserved.promise,entered.promise]);
      expect(await client.observe(ref)).toMatchObject({state:'working',delivery:'verified'});
      release.resolve();
      await expect(starting).rejects.toThrow('실행 세대가 바뀌었습니다');
      const saved=store.db.query('SELECT receiver FROM client_refs WHERE id=?').get(ref.remoteRef) as {receiver:string};
      expect(JSON.parse(saved.receiver).generation).toBe(generation);
      expect(await client.observe(ref)).toMatchObject({state:'working',delivery:'verified'});
      expect(c.sent.filter(message=>message.op==='create')).toHaveLength(1);
      expect(f.machine.starts).toHaveLength(1);
    }finally{release.resolve();await starting.catch(()=>undefined);store.close();f.store.close();}
  });
  test('a dirty receiver checkout yields a durable refusal without starting a Workroom',async()=>{
    const f=fixture();await f.allow();
    const primary=f.machine.host.primary;
    f.machine.host.primary=async(...args)=>({...await primary(...args),trackedChanges:['private-draft.ts']});
    const c=channel(f),store=RemoteTeamStore.memory(),client=new RemoteTeamClient(store,c.transport);c.fault.drop=true;
    const input={target,baseCommit,title:'Remote',goal:'Fixture',member:{agent:'claude' as const,task:'Fixture'},requestId:'leader-dirty-receiver'};
    const started=await client.start(input);
    expect(started.state).toBe('unknown');
    expect(await client.observe(started.ref)).toMatchObject({state:'failed',delivery:'not-sent',note:expect.stringContaining('커밋되지 않은 변경')});
    f.machine.host.primary=primary;
    expect(await client.start(input)).toMatchObject({ref:started.ref,state:'failed',delivery:'not-sent'});
    expect(await client.observe(started.ref)).toMatchObject({state:'failed',delivery:'not-sent',note:expect.stringContaining('커밋되지 않은 변경')});
    expect(await client.close(started.ref)).toEqual({closed:'not-running'});
    expect(c.sent.filter(r=>r.op==='create')).toHaveLength(1);
    expect(f.machine.starts).toHaveLength(0);expect(f.machine.worktrees).toHaveLength(0);
    expect(f.machine.closes).toHaveLength(0);store.close();f.store.close();
  });
  test('the receiving checkout must match the leader commit before creating a worktree, even after a lost reply',async()=>{
    const f=fixture();await f.allow();
    const c=channel(f),store=RemoteTeamStore.memory(),client=new RemoteTeamClient(store,c.transport);
    const primary=f.machine.host.primary;
    f.machine.host.primary=async(...args)=>({...await primary(...args),head:'b'.repeat(40)});
    c.fault.drop=true;
    const input={target,baseCommit,title:'Same commit',goal:'Verify one checkout',member:{agent:'codex' as const,task:'Run both host checks'},requestId:'leader-sha-mismatch'};
    const started=await client.start(input);
    expect(started.state).toBe('unknown');
    expect(await client.observe(started.ref)).toMatchObject({state:'failed',delivery:'not-sent',note:expect.stringContaining('같은 기준 커밋')});
    expect(c.sent.filter(r=>r.op==='create')).toEqual([expect.objectContaining({baseCommit})]);
    expect(f.service.store.all()).toHaveLength(0);
    expect(f.machine.worktrees).toHaveLength(0);
    expect(f.machine.starts).toHaveLength(0);
    f.machine.host.primary=primary;
    expect(await client.start(input)).toMatchObject({state:'failed',delivery:'not-sent',ref:started.ref});
    expect(c.sent.filter(r=>r.op==='create')).toHaveLength(1);
    store.close();f.store.close();
  });
  test('an older receiver is discoverable but gets no create without verifying source-binding support',async()=>{
    const f=fixture();await f.allow();
    const c=channel(f),store=RemoteTeamStore.memory(),client=new RemoteTeamClient(store,c.transport);
    c.fault.legacyBaseBinding=true;
    expect(await client.projects({deviceId:target.deviceId,endpointId:target.endpointId})).toEqual([{projectId:'project-a',name:'A'}]);
    await expect(client.start({target,baseCommit,title:'Legacy receiver',goal:'Fixture',member:{agent:'codex',task:'Fixture'},requestId:'legacy-receiver-check'})).rejects.toThrow('기준 커밋 확인');
    expect(c.sent.every(r=>r.op==='projects')).toBe(true);
    expect((store.db.query('SELECT count(*) AS n FROM client_refs').get() as {n:number}).n).toBe(0);
    expect(f.machine.starts).toHaveLength(0);
    store.close();f.store.close();
  });
  test('unknown send before admission is never retried under another control ID',async()=>{
    const f=fixture();await f.allow();const c=channel(f),store=RemoteTeamStore.memory(),client=new RemoteTeamClient(store,c.transport);c.fault.before=true;
    const started=await client.start({target,baseCommit,title:'Remote',goal:'Fixture',member:{agent:'codex',task:'Fixture'},requestId:'leader-original-02'});c.fault.before=false;
    await client.observe(started.ref);expect(c.sent.filter(r=>r.op==='create')).toHaveLength(1);expect(f.machine.starts).toHaveLength(0);store.close();f.store.close();
  });
  test('full sender receipts refuse a fresh launch before allocating another proxy record',async()=>{
    const f=fixture(),store=RemoteTeamStore.memory(),c=channel(f),client=new RemoteTeamClient(store,c.transport);
    store.db.transaction(()=>{for(let i=0;i<4096;i++)store.db.query('INSERT INTO client_calls(id,fingerprint) VALUES(?,?)').run('fixture-'+i,'fixture');})();
    await expect(client.start({target,baseCommit,title:'Remote',goal:'Fixture',member:{agent:'codex',task:'Fixture'},requestId:'capacity-original-id'})).rejects.toThrow('한도');
    expect((store.db.query('SELECT count(*) AS n FROM client_refs').get() as {n:number}).n).toBe(0);expect(c.sent).toHaveLength(0);store.close();f.store.close();
  });
  test('the existing local team service creates a remote member through its actual proxy instead of a local checkout',async()=>{
    const f=fixture();await f.allow();const c=channel(f),store=RemoteTeamStore.memory(),client=new RemoteTeamClient(store,c.transport),local=localHost();local.host.remote=client;
    const service=new WorkroomTeamService(local.host,new WorkroomTeamStore(null));
    const parsed=parseWorkroomTeamRequest({op:'create',portId:'leader-project',requestId:'mixed-original-id',title:'Across Macs',goal:'Fixture',members:[{agent:'codex',surface:'internal',task:'Fixture',remote:target}]});if(parsed.op!=='create')throw Error('create expected');
    const {team}=await service.create(parsed,null);expect(team.members[0]?.execution?.kind).toBe('remote');expect(team.members[0]?.worktreePath).toBe('');expect(team.members[0]?.branch).toBe('');
    expect(local.worktrees).toHaveLength(0);expect(local.starts).toHaveLength(0);expect(f.machine.starts).toHaveLength(1);
    expect(f.service.store.all()[0]?.baseCommit).toBe(team.baseCommit);
    expect(c.sent.filter(r=>r.op==='create')).toEqual([expect.objectContaining({baseCommit:team.baseCommit})]);
    await runTeamMemberOperation({service,external:{} as never,readWorkroom:async()=>{throw Error('no local terminal');}},{op:'member',teamId:team.id,memberId:'m1',operation:'send',requestId:'leader-instruct-id',text:'Next fixture'},null);expect(f.machine.inputs).toHaveLength(1);
    await service.close({op:'close',teamId:team.id,deleteMergedBranches:true},null);expect(f.machine.closes).toHaveLength(1);expect(local.removed).toHaveLength(0);expect(f.machine.removed).toHaveLength(0);store.close();f.store.close();
  });
  test('one team request starts a local and a remote member from the same commit and receives both reports',async()=>{
    const f=fixture();await f.allow();
    const c=channel(f),store=RemoteTeamStore.memory(),machine=localHost();
    machine.host.remote=new RemoteTeamClient(store,c.transport);
    const localStore=new WorkroomTeamStore(null),service=new WorkroomTeamService(machine.host,localStore);
    const localStarted=Promise.withResolvers<void>(),remoteWaiting=Promise.withResolvers<void>(),releaseRemote=Promise.withResolvers<void>();
    const localStart=machine.host.start;
    machine.host.start=async input=>{
      const result=await localStart(input);
      localStarted.resolve();
      return result;
    };
    f.machine.pause(async()=>{
      remoteWaiting.resolve();
      await releaseRemote.promise;
    });
    try {
      const request=parseWorkroomTeamRequest({op:'create',portId:'leader-project',requestId:'same-source-two-devices',title:'Two devices',goal:'Check the same revision',members:[
        {agent:'codex',surface:'internal',task:'Check the receiver fixture',remote:target},
        {agent:'codex',surface:'internal',task:'Check the Mac fixture'},
      ]});
      if(request.op!=='create')throw Error('create expected');
      const creation=service.create(request,null);
      try {
        await Promise.race([
          Promise.all([localStarted.promise,remoteWaiting.promise]),
          Bun.sleep(1_000).then(()=>{throw Error('Remote admission held back the local worker');}),
        ]);
        expect(localStore.all()[0]?.members[0]).toMatchObject({state:'starting',execution:{kind:'remote'}});
        expect(f.machine.starts).toHaveLength(0);
        expect(machine.starts).toHaveLength(1);
      } finally {
        releaseRemote.resolve();
        await creation.catch(()=>{});
      }
      const {team}=await creation;
      expect(team.members.map(member=>member.state)).toEqual(['working','working']);
      expect(machine.starts).toHaveLength(1);
      expect(f.machine.starts).toHaveLength(1);
      const receiverTeam=f.service.store.all()[0]!;
      expect(receiverTeam.baseCommit).toBe(team.baseCommit);
      await service.report({op:'report',teamId:team.id,memberId:'m2',status:'done',summary:'Local fixture passed'},null);
      await f.service.report({op:'report',teamId:receiverTeam.id,memberId:'m1',status:'done',summary:'Receiver fixture passed'},null);
      const result=await service.read({op:'read',teamId:team.id});
      expect(result.team?.members.map(member=>member.report?.summary)).toEqual(['Receiver fixture passed','Local fixture passed']);
      expect(await service.create(request,null)).toMatchObject({replayed:true,team:{id:team.id}});
      expect(c.sent.filter(row=>row.op==='create')).toHaveLength(1);
      expect(machine.starts).toHaveLength(1);
      expect(f.machine.starts).toHaveLength(1);
    }finally{store.close();f.store.close();}
  });
  test('team views and waits recover slow remote status and the original report after disconnect',async()=>{
    const f=fixture();await f.allow();
    const c=channel(f),store=RemoteTeamStore.memory(),senderMachine=localHost();
    senderMachine.host.remote=new RemoteTeamClient(store,c.transport);
    const service=new WorkroomTeamService(senderMachine.host,new WorkroomTeamStore(null));
    const createTeam=parseWorkroomTeamRequest({op:'create',portId:'leader-project',requestId:'slow-remote-team',title:'Across Macs',goal:'Fixture',members:[{agent:'claude',surface:'internal',task:'Fixture',remote:target}]});
    if(createTeam.op!=='create')throw Error('create expected');
    c.fault.statusDelayMs=1_700;
    try{
      const {team}=await service.create(createTeam,null);
      expect(team.members[0]).toMatchObject({state:'working',delivery:'verified'});
      expect(c.sent.filter(row=>row.op==='status')).toHaveLength(0);
      const running=await service.read({op:'read',teamId:team.id});
      expect(running.team?.members[0]).toMatchObject({state:'working',delivery:'verified'});

      c.fault.statusOffline=true;
      const disconnected=await service.read({op:'read',teamId:team.id});
      expect(disconnected.team).toMatchObject({settled:0,members:[{state:'unknown',delivery:'verified'}]});
      const wait={op:'wait',teamId:team.id,until:'all',afterCursor:disconnected.team!.settledCursor} as const;
      expect(await service.wait({...wait,timeoutMs:100})).toMatchObject({timedOut:true,team:{settled:0}});

      const receiverTeam=f.service.store.all()[0]!;
      await f.service.report({op:'report',teamId:receiverTeam.id,memberId:'m1',status:'done',summary:'Receiver confirmed completion'},null);
      c.fault.statusOffline=false;
      expect(await service.wait({...wait,timeoutMs:4_000})).toMatchObject({timedOut:false,team:{settled:1,members:[{
        state:'reported',delivery:'verified',report:{status:'done',summary:'Receiver confirmed completion',provenance:'member'},
      }]}});
      expect(f.machine.starts).toHaveLength(1);
      expect(c.sent.filter(row=>row.op==='create')).toHaveLength(1);
    }finally{store.close();f.store.close();}
  },10_000);
  test('remote views report local input without sending screen text or ending the team',async()=>{
    const prompt=['Quick safety check: Is this a project you created or one you trust? (Like your own code, a',
      ...Array.from({length:9},()=> 'Wrapped trust explanation'),
      'Trusting this folder loads .claude/settings.json (runs commands).',
      '❯ No, exit','Yes, I trust this folder','/private/receiver/worktree'];
    expect(workroomScreenInputBlock([...prompt,'> '])).toBeNull();
    expect(workroomScreenInputBlock(prompt.slice(1))).toBeNull();
    let screen=prompt;
    let duringScreen=()=>{};
    const f=fixture(undefined,undefined,async()=>{duringScreen();return workroomScreenInputBlock(screen)==='question';});await f.allow();
    const c=channel(f),store=RemoteTeamStore.memory(),leader=localHost();
    leader.host.remote=new RemoteTeamClient(store,c.transport);
    const service=new WorkroomTeamService(leader.host,new WorkroomTeamStore(null));
    const input=parseWorkroomTeamRequest({op:'create',portId:'leader-project',requestId:'remote-local-input',title:'Across Macs',goal:'Fixture',members:[{agent:'claude',surface:'internal',task:'Fixture',remote:target}]});
    if(input.op!=='create')throw Error('create expected');
    try{
      const {team}=await service.create(input,null);
      const wait=await service.wait({op:'wait',teamId:team.id,timeoutMs:1_000,until:'all',afterCursor:team.settledCursor});
      expect(wait).toMatchObject({timedOut:false,reason:'remote-attention',team:{settled:0,members:[{state:'working',delivery:'verified',awaitingLocalInput:true}]}});
      expect(teamPanelView(wait.team,'leader-fixture').members[0]?.awaitingLocalInput).toBe(true);
      const statusRequest=c.sent.find(row=>row.op==='status')!;
      const modern=(await f.dispatch(statusRequest)).result;
      expect(JSON.stringify(modern)).not.toContain('/private/receiver');
      expect(JSON.stringify(modern)).not.toContain('settings.json');
      const {includeAttention:_includeAttention,...legacyStatus}=statusRequest;
      expect((await f.dispatch(legacyStatus)).result).not.toMatchObject({status:{awaitingLocalInput:true}});
      screen=['> '];
      expect((await service.read({op:'read',teamId:team.id})).team?.members[0]?.awaitingLocalInput).toBeUndefined();
      c.fault.legacyStatus=true;
      expect((await service.read({op:'read',teamId:team.id})).team?.members[0]?.state).toBe('working');
      expect(c.sent.filter(row=>row.op==='status').slice(-2).map(row=>row.includeAttention)).toEqual([true,undefined]);
      expect((await service.read({op:'read',teamId:team.id})).team?.members[0]?.state).toBe('working');
      expect(c.sent.at(-1)?.includeAttention).toBeUndefined();
      expect(c.sent.filter(row=>row.op==='create')).toHaveLength(1);
      expect(f.machine.inputs).toHaveLength(0);
      screen=prompt;duringScreen=()=>{f.scopeState.registered=false;};
      await expect(f.dispatch(statusRequest)).rejects.toThrow('허용이 변경');
    }finally{store.close();f.store.close();}
  });
  test('cross-device lookup keeps all matching registrations and distinguishes missing coverage from no match', async()=>{
    const peers=[
      {deviceId:'mac',endpointId:'mac-teams',name:'3호'},
      {deviceId:'missing',endpointId:'offline-teams',name:'4호'},
      {deviceId:'other',endpointId:'other-teams',name:'5호'},
    ];
    const requests:string[]=[];
    const result=await findProjectDevices('Example Project',{
      localProjects:async()=>[{projectId:'l',name:'Example Project'}],
      directory:async()=>({devices:peers,unavailableDevices:[{name:'2호',reason:'teams-registration-unverified'}]}),
      projects:async device=>{
        requests.push(device.endpointId);
        if(device.deviceId==='missing')throw Error('private transport error or path');
        return device.deviceId==='mac'
          ? [{projectId:'r1',name:'examplePROJECT'},{projectId:'r2',name:'EXAMPLE project'}]
          : [{projectId:'unrelated',name:'My Example Project'}];
      },
    });
    expect(requests).toEqual(['mac-teams','offline-teams','other-teams']);
    expect(result).toEqual({projectName:'Example Project',directory:'checked',allChecked:false,
      local:{state:'checked',projects:[{projectId:'l',name:'Example Project'}]},
      devices:[
        {deviceId:'mac',name:'3호',state:'checked',projects:[{projectId:'r1',name:'examplePROJECT'},{projectId:'r2',name:'EXAMPLE project'}]},
        {deviceId:'missing',name:'4호',state:'unavailable',reason:'shared-catalog-unavailable'},
        {deviceId:'other',name:'5호',state:'checked',projects:[]},
        {name:'2호',state:'unavailable',reason:'teams-registration-unverified'},
      ],
    });
  });

  test('cross-device lookup marks deferred peers and permits a verified no-match', async()=>{
    const devices=Array.from({length:10},(_,index)=>({deviceId:String(index),endpointId:String(index),name:String(index)}));
    const requests:string[]=[];
    const deps={
      localProjects:async()=>[],
      directory:async()=>({devices}),
      projects:async(device:typeof devices[number])=>{requests.push(device.deviceId);return [];},
    };
    const bounded=await findProjectDevices('Absent',deps);
    expect(requests).toHaveLength(8);
    expect(bounded.devices.at(-1)).toMatchObject({deviceId:'9',reason:'lookup-limit'});
    expect(bounded.allChecked).toBe(false);
    const complete=await findProjectDevices('Absent',{...deps,directory:async()=>({devices:devices.slice(0,2)})});
    expect(complete.allChecked).toBe(true);
    expect(complete.devices.every(row=>row.state==='checked'&&row.projects.length===0)).toBe(true);
  });

  test('strict MCP discovery and member selection retain explicit remote IDs and refuse authority shortcuts',()=>{
    expect(AGENTSTOZ_USE_MCP_TOOLS.some(t=>t.name==='agentstoz_use_team_remote_devices')).toBe(true);
    expect(agentsToZUseMcpActionForTool('agentstoz_use_team_remote_devices',{},'control-port')).toMatchObject({action:'workroom-team',team:{op:'remote-devices'}});
    expect(AGENTSTOZ_USE_MCP_TOOLS.some(t=>t.name==='agentstoz_use_team_remote_projects')).toBe(true);
    expect(agentsToZUseMcpActionForTool('agentstoz_use_team_remote_projects',{deviceId:receiver,endpointId:receiverEndpoint},'control-port')).toMatchObject({action:'workroom-team',team:{op:'remote-projects',deviceId:receiver,endpointId:receiverEndpoint}});
    expect(parseTeamMemberWithRemote({agent:'codex',surface:'internal',task:'Fixture',remote:target}).remote).toEqual(target);
    expect(agentstozMcpAgentChoice('agentstoz_use_create_team',{members:[{task:'Fixture',surface:'internal',remote:target}]})).toMatchObject({selectionRequired:true,stage:'agent'});
    expect(()=>parseWorkroomTeamRequest({op:'remote-devices',projectIds:['private']})).toThrow();
    const lookup=agentsToZUseMcpActionForTool('agentstoz_use_find_project_devices',{projectName:' Project A '},'control-port');
    expect(lookup).toMatchObject({action:'workroom-team',team:{op:'find-project-devices'}});
    expect(parseWorkroomTeamRequest(lookup.team)).toEqual({op:'find-project-devices',projectName:'Project A'});
    for(const request of [{projectName:'a',endpointId:receiverEndpoint},{projectName:'a\nb'},{projectName:'  '}]){
      expect(()=>parseWorkroomTeamRequest({op:'find-project-devices',...request})).toThrow();
    }
    for(const extra of [{path:'/other'},{bypassPermissions:true},{sessionId:'some-session'},{remote:target}])expect(()=>parseRemoteTeamRequest({...request(),member:{...request().member,...extra}})).toThrow();
    for(const extra of [{accountId:'x'},{bypassPermissions:false},{surface:'app'},{launchOptions:{}},{sessionId:'open-session'}])expect(()=>parseTeamMemberWithRemote({agent:'codex',surface:'internal',task:'Fixture',remote:target,...extra})).toThrow();
    expect(()=>parseRemoteTeamResponse({outcome:'instructed',delivery:'verified',sessionId:'private-session'})).toThrow();
    expect(()=>parseRemoteTeamResponse({outcome:'unknown',ref:null})).toThrow();
    expect(()=>parseRemoteTeamRequest({...request(),baseCommit:'main'})).toThrow();
    expect(()=>parseRemoteTeamRequest({...request(),baseCommit:'a'.repeat(7)})).toThrow();
    expect(()=>parseRemoteTeamResponse({outcome:'projects',projects:[],baseBinding:false})).toThrow();
    expect(()=>parseRemoteTeamResponse({outcome:'projects',projects:[{projectId:'project-a',name:'A',path:'/private'}]})).toThrow();
  });
  test('native terminal spawn and input gates preserve a late common-consent withdrawal',async()=>{
    let active=true,spawned=false;const guard:TeamEffectGuard={active:()=>active,beforeEffect:async()=>{if(!active)throw Error('withdrawn');}};
    const host=createWorkroomTeamHost({gitPath:'/fixture/git',resolveProject:async()=>{throw Error('unused');},targetCwd:async()=>null,ensureExclude:async()=>{},seedConfig:()=>{},withLease:async(_p,_l,f)=>f(),terminal:{
      perform:async(_body,_authority,options)=>{await options?.startGuard?.({} as never);active=false;options?.startEffectGate?.(()=>{spawned=true;});return{session:{id:'fixture'}} as never;},runningSession:()=>null,retiredSession:()=>null,sessionActivity:()=>({} as never),wholeSubmissionSupported:()=>true,submitHostInstruction:async input=>{await input.beforeInput?.();active=false;input.writeEffectGate?.(()=>{spawned=true;});return{state:'written'};},
    }});
    await expect(host.start({targetId:'fixture',agent:'codex',prompt:'Fixture',requestId:'original-guard',effort:{requestText:'Fixture'},guard})).rejects.toThrow('변경');expect(spawned).toBe(false);
    active=true;await expect(host.instruct({sessionId:'fixture',prompt:'Fixture',requestId:'original-input',guard})).rejects.toThrow('변경');expect(spawned).toBe(false);
  });
});

describe('remote Teams names the community gate that refused, not the native component message',()=>{
  // Regression (2026-11-06, 3호): with the community connection off, team_remote_devices and the Teams settings panel said
  // only "invalid component context". They now get the same code and sentence as an OPS request.
  test('each community failure becomes a named Teams refusal; a Teams refusal and a success pass through',async()=>{
    const {CommunityComponentError}=await import('../src/communityComponentIdentity');
    const {remoteTeamsCommunityStep}=await import('../src/remoteTeamsCommunityGate');
    const {communityControlFailureText}=await import('../src/communityControlFailure');
    const refused=async(stage:'authorization'|'directory',error:unknown)=>{
      try{await remoteTeamsCommunityStep(stage,async()=>{throw error;});}catch(caught){return caught as RemoteTeamError;}
      throw Error('expected a refusal');
    };
    const localOff=await refused('authorization',new CommunityComponentError('local-off','invalid component context'));
    expect(localOff).toBeInstanceOf(RemoteTeamError);expect(localOff.code).toBe('COMMUNITY_COMPONENT_LOCAL_OFF');
    expect(localOff.message).toBe(communityControlFailureText('COMMUNITY_COMPONENT_LOCAL_OFF','teams')!);
    expect(localOff.message).not.toContain('invalid component context');
    const feature=await refused('authorization',new CommunityComponentError('feature-not-approved','component not permitted'));
    expect(feature.code).toBe('COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED');expect(feature.message).toContain('「Teams 작업」');
    expect((await refused('authorization',new CommunityComponentError('enrollment-required',COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED))).code).toBe('COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED');
    // Phase 1 C7: same code, the sentence of a runtime build whose Control has not connected to the person's own community.
    const notConnected=await refused('authorization',new CommunityComponentError('not-connected',COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED,'registration:not-configured'));
    expect([notConnected.code,notConnected.message]).toEqual(['COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED','이 Mac은 아직 내 커뮤니티에 연결되지 않았습니다. 헬프데스크 →「내 커뮤니티 만들기·연결」을 한 번 하면 켜집니다.']);
    expect((await refused('directory',Error('boom'))).code).toBe('COMMUNITY_COMPONENT_DIRECTORY_UNAVAILABLE');
    expect((await refused('directory',new TypeError('fetch failed'))).code).toBe('COMMUNITY_ACCESS_UNAVAILABLE');
    const consent=new RemoteTeamError('REMOTE_TEAMS_CONSENT_REQUIRED','현재 Main의 커뮤니티 연결을 확인하세요.');
    expect(await refused('authorization',consent)).toBe(consent);
    expect(await remoteTeamsCommunityStep('directory',async()=>[1,2])).toEqual([1,2]);
  });
  test('the API reads Teams authorization and directory only through the gate, and the MCP route keeps the code',async()=>{
    const source=await Bun.file(join(import.meta.dir,'..','api-server.ts')).text();
    const scope=source.slice(source.indexOf('async function remoteTeamsScope('),source.indexOf('async function communityTeamProjects('));
    const devices=source.slice(source.indexOf('async function remoteTeamsDevices('),source.indexOf('async function communityMobileWorkrooms('));
    for(const body of [scope,devices]){
      expect(body.length).toBeGreaterThan(100);
      expect(body).not.toContain('communityComponentIdentity.currentAuthorization(');expect(body).not.toContain('communityComponentIdentity.directory(');
      expect(body).toContain("remoteTeamsCommunityStep('authorization'");
    }
    expect(devices).toContain("remoteTeamsCommunityStep('directory'");expect(scope).toContain("remoteTeamsCommunityStep('directory'");
    const route=source.slice(source.indexOf("if (request.action === 'workroom-team') {"),source.indexOf("if(request.action==='platform-cli'){"));
    expect(route).toContain('if (error instanceof RemoteTeamError) throw new AgentsToZUseControlError(error.message, error.code, 409);');
  });
});
