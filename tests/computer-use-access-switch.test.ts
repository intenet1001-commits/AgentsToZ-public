/**
 * Computer use on/off: the person switches a scope on in the app, an AI connection asks with request-access and
 * Control still asks the person for each request. The AI names nothing (scope, label, permissions), cannot flip the
 * switch, and off ends every grant and waiting request. No connection is picked by the person.
 */
import {describe,expect,test} from 'bun:test';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {computerScopeApprovalBytes} from '../src/computerUseScopeApproval';
import {COMPUTER_USE_REMOTE_DESKTOP_CLIENTS,COMPUTER_USE_SCOPE_LIMITS,COMPUTER_USE_SCOPE_OPERATIONS,COMPUTER_USE_SCOPE_PERMISSIONS,parseComputerScopeAgentRequest} from '../src/computerUseScopeProtocol';
import {COMPUTER_USE_SCOPE_MCP_TOOL,computerUseScopeMcpRequest} from '../src/computerUseScopeMcp';
import {ComputerUseRecovery} from '../src/computerUseRecovery';
import {ComputerUseRuntime} from '../src/computerUseRuntime';
import {LiveExternalInputBlocked} from '../src/liveExternalInput';
import {computerUseAccessSwitchFile,type ComputerUseAccessSwitchStore} from '../src/computerUseAccessSwitch';
import type {ComputerCallerHost} from '../src/computerUseCallerHost';

const app={bundleId:'com.apple.calculator',teamId:'',codeHash:'ab'.repeat(20),pid:435,processStart:'123456'};
const desktop={kind:'desktop' as const},appScope={kind:'application' as const,application:app};
const owner={pid:912,start:'100001'};
const keys=()=>{const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});const jwk=pair.publicKey.export({format:'jwk'});return {...pair,point:Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')])};};
const signed=(r:any,k:ReturnType<typeof keys>,issuedAt=Date.now())=>{const payload={version:2 as const,approvalId:r.approvalId,scope:r.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS],caller:r.caller,owner:r.owner,issuedAt,expiresAt:r.expiresAt};return {...payload,signature:sign('sha256',computerScopeApprovalBytes(payload),k.privateKey).toString('base64')};};
const tick=()=>new Promise(resolve=>setTimeout(resolve,5));

function fixture(host:ComputerCallerHost={state:'known',bundleIds:['com.stablyai.orca']},accessSwitch?:ComputerUseAccessSwitchStore,
                 options:ConstructorParameters<typeof ComputerUseRuntime>[2]={},ledgerPath=':memory:'){
  const k=keys(),recovery=new ComputerUseRecovery(ledgerPath),sent:any[]=[],requests:any[]=[];let clock=Date.now();
  const answers=new Map<string,'pending'|'approved'|'denied'>();
  // How Control answers: its Screen Recording switch, and whether a request is delivered, refused unsent or lost.
  const knobs={screenRecording:true,secureInput:false,control:null as 'agent'|'person'|'halted'|null,delivery:'ok' as 'ok'|'not-sent'|'answer-not-sent'|'unknown',attempts:0,beforeScopeStatus:undefined as (()=>Promise<void>)|undefined,
    standingScopes:undefined as string[]|undefined,paused:false,personAtRetirement:false,applications:[] as (typeof app)[],
    elements:false,observeRefusal:undefined as string|undefined,
    supportsApplicationOccupancy:false,occupancies:new Map<string,boolean>()};
  const channel={available:true,dispose(){},retire(body:any){sent.push(body);},async request(body:any):Promise<any>{sent.push(body);
    if(body.operation==='status')return {success:true,protocolVersion:1,workerProtocol:2,backgroundOnly:true,accessibility:true,secureInput:false,operations:['capture','click']};
    if(body.operation==='scope-status'){
      await knobs.beforeScopeStatus?.();
      return {success:true,scopeProtocolVersion:2,
        operations:[...COMPUTER_USE_SCOPE_OPERATIONS,...(knobs.supportsApplicationOccupancy?['scope-release-application']:[])],
        applicationOccupancies:[...knobs.occupancies].map(([id,person])=>({id,person})),
        accessibility:true,screenRecording:knobs.screenRecording,secureInput:knobs.secureInput,control:knobs.control,owner,
        ...(knobs.standingScopes?{standing:{scope:desktop,since:clock-1},standingScopes:knobs.standingScopes}:{}),
        ...(knobs.paused?{standingPausedUntil:clock+60000}:{})};
    }
    if(body.operation==='scope-catalog')return {success:true,applications:knobs.applications.map(application=>({name:'Fixture',application}))};
    if(body.operation==='scope-standing-off'){knobs.standingScopes=undefined;return {success:true};}
    if(body.operation==='scope-revoke'){
      if(body.occupancyId)knobs.occupancies.set(body.occupancyId,knobs.personAtRetirement);
      return {success:true,revoked:true,personHadControl:knobs.personAtRetirement,
        applicationOccupied:!!body.occupancyId&&!knobs.personAtRetirement};
    }
    if(body.operation==='scope-release-application'){
      if(body.takeBack)knobs.occupancies.set(body.occupancyId,true);
      else knobs.occupancies.delete(body.occupancyId);
      return {success:true};
    }
    if(body.operation==='scope-request-approval'){knobs.attempts++;
      if(knobs.delivery==='not-sent')throw Object.assign(Error('busy'),{notDispatched:true});
      if(knobs.delivery==='answer-not-sent')return {success:false,notDispatched:true,code:'native-busy'};
      if(knobs.delivery==='unknown')throw Error('connection lost');
      const auto=knobs.standingScopes?.includes(body.scope.kind)&&!knobs.paused;
      requests.push({...body,owner});answers.set(body.approvalId,auto?'approved':'pending');return {success:true,state:auto?'approved':'pending'};}
    if(body.operation==='scope-approval-status'){const state=answers.get(body.approvalId)??'unknown',r=requests.find(r=>r.approvalId===body.approvalId);
      return state==='approved'?{success:true,state,approval:signed(r,k,clock),helperPublicKey:k.point.toString('base64')}:{success:true,state};}
    // Control opens a switched-on grant with its 30-day technical horizon (ControlLimits.scopeGrantMs), from its own clock.
    if(body.operation==='scope-open-grant')return {success:true,bound:true,grant:'b'.repeat(32),expiresAt:clock+COMPUTER_USE_SCOPE_LIMITS.grantMs,scopeProtocolVersion:2,
      operations:[...COMPUTER_USE_SCOPE_OPERATIONS,...(knobs.elements?['scope-act']:[])],scope:body.scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS]};
    if(body.operation==='scope-observe'){
      if(knobs.observeRefusal)return {success:false,code:knobs.observeRefusal};
      const scope=requests.find(r=>r.caller.sessionId===body.caller.sessionId)?.scope;
      const active=scope?.application;
      if(active)return {success:true,scope,snapshotId:'native-observation',applications:[{id:'front',name:'Fixture',bundleId:active.bundleId}],
        foreground:{applicationId:'front',bundleId:active.bundleId,pid:active.pid,processStart:active.processStart},
        ...(body.elements===true?{elements:[],elementsApplicationId:'front'}:{}),
        displays:[{id:'fixture-display',originX:0,originY:0,width:100,height:100,scale:1,rotation:0}]};
    }
    if(body.operation==='scope-capture')return {success:true,displayId:body.displayId,mediaType:'image/jpeg',data:'AAAA',
      width:100,height:100,displayWidth:100,displayHeight:100,originX:0,originY:0};
    return {success:true};
  }};
  const runtime=new ComputerUseRuntime(channel,recovery,{...options,now:()=>clock,callerHost:async()=>host,accessSwitch});
  const answer=(state:'approved'|'denied',index=requests.length-1)=>answers.set(requests[index].approvalId,state);
  return {runtime,recovery,sent,requests,answer,knobs,advance:(ms:number)=>{clock+=ms;},close(){runtime.dispose();recovery.close();}};
}
const ask=(f:ReturnType<typeof fixture>,instance:string,client='claude-code')=>f.runtime.agent(instance,client,{operation:'scope-request-access'});
const status=(f:ReturnType<typeof fixture>,instance:string,client='claude-code')=>f.runtime.agent(instance,client,{operation:'scope-status'});
// The management status is a union across operations; these checks read its status fields.
const managed=(f:ReturnType<typeof fixture>):Promise<any>=>f.runtime.manage({operation:'status'});

describe('computer use switch',()=>{
  test('whole-Mac selection survives a restart; a process selection and unreadable settings start off',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'atz-computer-use-access-')),path=join(dir,'access.json'),store=computerUseAccessSwitchFile(path);
    const runtimes:ReturnType<typeof fixture>[]=[];
    const boot=()=>{const run=fixture(undefined,store);runtimes.push(run);return run;};
    try{
      await boot().runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      const restarted=boot();
      expect((await managed(restarted)).access).toEqual({enabled:true,scope:desktop});
      await restarted.runtime.manage({operation:'scope-access-set',enabled:true,scope:appScope});
      expect((await managed(boot())).access).toEqual({enabled:false});
      writeFileSync(path,'{');
      expect((await managed(boot())).access).toMatchObject({enabled:false,unreadable:true});
    }finally{for(const runtime of runtimes)runtime.close();rmSync(dir,{recursive:true,force:true});}
  });
  test('off by default: request-access is refused and Control receives no request',async()=>{
    const f=fixture();try{
      const first=await status(f,'1'.repeat(64));expect(first.access).toEqual({enabled:false});expect(first.guidance).toContain('꺼져 있습니다');
      await expect(ask(f,'1'.repeat(64))).rejects.toThrow('컴퓨터 유즈가 꺼져 있습니다');
      expect(f.requests).toHaveLength(0);
      expect((await managed(f)).access).toEqual({enabled:false});
    }finally{f.close();}
  });

  test('on: one Control request for the switched scope, labelled by the host; asking again does not send another',async()=>{
    const f=fixture();try{
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      const conn=(await status(f,'2'.repeat(64))).connection;
      const asked=await ask(f,'2'.repeat(64));
      expect(asked.state).toBe('pending');expect(asked.guidance).toContain('승인 검토 열기');
      expect(f.requests).toHaveLength(1);
      expect(f.requests[0].scope).toEqual(desktop);
      // Who asks and from where come from the registered connection and its process ancestry, never from the body.
      expect(f.requests[0].label).toBe(`연결 ${conn.code.slice(0,8)} / claude-code · Orca · 전체 Mac`);
      expect(f.requests[0].caller.sessionId).toBe(conn.id);
      expect((await ask(f,'2'.repeat(64))).state).toBe('pending');
      expect(f.requests).toHaveLength(1);
      // The person approves in Control; the AI then reads its grant from status, and asking again says so.
      f.answer('approved');
      const ready=await status(f,'2'.repeat(64));expect(ready.grants).toHaveLength(1);expect(typeof ready.grants[0].grant).toBe('string');
      expect((await ask(f,'2'.repeat(64))).state).toBe('granted');
      expect(f.requests).toHaveLength(1);
    }finally{f.close();}
  });

  test('the AI names nothing and cannot flip the switch through its own path',async()=>{
    const f=fixture();try{
      for(const extra of [{scope:desktop},{label:'x'},{permissions:['screen']},{connectionId:'c'}]){
        expect(()=>parseComputerScopeAgentRequest({operation:'scope-request-access',...extra})).toThrow();
        expect(()=>computerUseScopeMcpRequest({operation:'request-access',...extra})).toThrow();
      }
      expect(computerUseScopeMcpRequest({operation:'request-access'})).toEqual({operation:'scope-request-access'});
      expect(COMPUTER_USE_SCOPE_MCP_TOOL.inputSchema.properties.operation.enum).toContain('request-access');
      await expect(f.runtime.agent('3'.repeat(64),'claude-code',{operation:'scope-access-set',enabled:true,scope:desktop})).rejects.toThrow();
      await expect(f.runtime.agent('3'.repeat(64),'claude-code',{operation:'scope-request-access',scope:desktop})).rejects.toThrow();
      expect((await managed(f)).access).toEqual({enabled:false});
      expect(f.requests).toHaveLength(0);
    }finally{f.close();}
  });

  test('app handoff checks the intended scope and waits for that connection’s approval',async()=>{
    const f=fixture(),instance='f'.repeat(64),applicationBundleId=app.bundleId;
    const target=(operation:string)=>f.runtime.agent(instance,'claude-code',{operation,applicationBundleId});
    try{
      expect(await target('scope-status')).toMatchObject({applicationTarget:{bundleId:applicationBundleId,state:'access-off'}});
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      expect(await target('scope-status')).toMatchObject({applicationTarget:{state:'different-scope'}});
      expect(await target('scope-request-access')).toMatchObject({state:'not-requested',applicationTarget:{state:'different-scope'}});
      expect(f.requests).toHaveLength(0);
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:appScope});
      expect(await target('scope-status')).toMatchObject({applicationTarget:{state:'approval-required'},grants:[]});
      expect(await target('scope-request-access')).toMatchObject({state:'pending'});
      expect(await target('scope-status')).toMatchObject({applicationTarget:{state:'approval-pending'},grants:[]});
      expect(f.requests).toHaveLength(1);
      expect(f.requests[0].scope).toEqual(appScope);
      f.answer('approved');
      expect(await target('scope-status')).toMatchObject({
        applicationTarget:{state:'approved'},
        grants:[{scope:appScope,epoch:1,owner:'agent'}],
      });
    }finally{f.close();}
  });

  test('Live changes apps with existing application standing consent and asks Control only for an exact process',async()=>{
    const f=fixture(),h={...app,bundleId:'com.nousresearch.hermes',pid:551},c={...app,bundleId:'com.openai.codex'};
    f.knobs.standingScopes=['application','desktop'];
    f.knobs.applications=[c,h];
    try{
      const first=await f.runtime.liveApplicationInput('phone-one',c.bundleId,()=>true);
      first.release();
      const second=await f.runtime.liveApplicationInput('phone-one',h.bundleId,()=>true);
      expect(f.requests.map(r=>r.scope)).toEqual([{kind:'application',application:c},{kind:'application',application:h}]);
      expect(f.requests[1].caller.sessionId).not.toBe(f.requests[0].caller.sessionId);
      await f.runtime.manage({operation:'scope-access-set',enabled:false});
      const observations=f.sent.filter(r=>r.operation==='scope-observe').length;
      expect(()=>second.observe()).toThrow('권한이 변경되었습니다');
      expect(f.sent.filter(r=>r.operation==='scope-observe')).toHaveLength(observations);
      second.release();
    }finally{f.close();}
  });

  test('Live keeps a native protected observation refusal separate from an uncertain input',async()=>{
    const f=fixture(),target={...app,bundleId:'com.openai.codex'};
    f.knobs.standingScopes=['application','desktop'];
    f.knobs.applications=[target];
    f.knobs.elements=true;
    f.knobs.observeRefusal='protected-foreground';
    try{
      const composer=await f.runtime.liveApplicationInput('phone-one',target.bundleId,()=>true);
      const observation=composer.observe();
      await expect(observation).rejects.toBeInstanceOf(LiveExternalInputBlocked);
      await expect(observation).rejects.toThrow('protected-foreground');
      expect(f.sent.filter(r=>r.operation==='scope-observe')).toHaveLength(1);
      expect(f.sent.filter(r=>r.operation==='scope-act')).toHaveLength(0);
      composer.release();
    }finally{f.close();}
  });

  test('a Live app stays occupied across actions and connection expiry until the person takes it back',async()=>{
    const f=fixture(),c={...app,bundleId:'com.openai.codex'},use='1'.repeat(64);
    f.knobs.standingScopes=['application','desktop'];
    f.knobs.applications=[c];
    const open=(owner:string)=>f.runtime.liveApplicationInput(owner,c.bundleId,()=>true);
    try{
      const first=await open('phone-one');
      const {applicationClaims:[claim]}=(await managed(f)).scoped;
      expect(claim).toMatchObject({bundleId:c.bundleId,source:'live',state:'agent'});
      expect(claim.ownerKey).toBeUndefined();
      first.release();
      f.advance(180_000);
      expect((await managed(f)).scoped.applicationClaims).toEqual([{...claim,state:'awaiting-grant',grantId:undefined}]);
      await expect(open('phone-two')).rejects.toThrow('점유 중');
      await expect(ask(f,use)).rejects.toThrow('점유 중');
      expect(f.requests).toHaveLength(1);

      const again=await open('phone-one');
      expect(f.requests).toHaveLength(2);
      expect((await managed(f)).scoped.applicationClaims[0].id).toBe(claim.id);
      await f.runtime.manage({operation:'scope-application-take-back',id:claim.id});
      await expect(again.observe()).rejects.toThrow('허용한 컴퓨터 제어 연결');
      expect((await managed(f)).scoped.applicationClaims[0]).toMatchObject({id:claim.id,state:'person'});
      await expect(open('phone-one')).rejects.toThrow('직접 하기');
      await expect(open('phone-two')).rejects.toThrow('직접 하기');
      expect(f.requests).toHaveLength(2);

      await f.runtime.manage({operation:'scope-application-release',id:claim.id});
      const next=await open('phone-two');
      expect(f.requests).toHaveLength(3);
      expect((await managed(f)).scoped.applicationClaims[0].state).toBe('agent');
      next.release();
    }finally{f.close();}
  });

  test('a native bar takeover received when Live releases remains in force on the next request',async()=>{
    const f=fixture(),c={...app,bundleId:'com.openai.codex'};
    f.knobs.standingScopes=['application','desktop'];
    f.knobs.applications=[c];
    try{
      const open=()=>f.runtime.liveApplicationInput('phone-one',c.bundleId,()=>true);
      const control=await open();
      expect((await managed(f)).scoped.applicationClaims[0].state).toBe('agent');
      f.knobs.personAtRetirement=true;
      control.release();
      // No 'person' was returned by an earlier status or input; the close acknowledgement only
      // carries the native bar state for the exact grant that actually ended.
      await expect(open()).rejects.toThrow('직접 하기');
      expect((await managed(f)).scoped.applicationClaims[0].state).toBe('person');
      expect(f.requests).toHaveLength(1);
    }finally{f.close();}
  });

  test('Live retires only the input grant and keeps native occupancy until the person takes that app back',async()=>{
    const f=fixture(),c={...app,bundleId:'com.openai.codex'},h={...app,bundleId:'com.nousresearch.hermes',pid:551};
    f.knobs.standingScopes=['application'];
    f.knobs.supportsApplicationOccupancy=true;
    f.knobs.elements=true;
    f.knobs.applications=[c,h];
    const open=(bundleId:string)=>f.runtime.liveApplicationInput('phone-one',bundleId,()=>true);
    try{
      const first=await open(c.bundleId);
      const id=(await managed(f)).scoped.applicationClaims[0].id;
      first.release();
      expect(()=>first.observe()).toThrow('입력 권한이 변경되었습니다.');
      f.advance(11_000);
      expect((await managed(f)).scoped.applicationClaims).toMatchObject([{id,bundleId:c.bundleId,state:'agent'}]);
      expect(f.sent).toContainEqual(expect.objectContaining({operation:'scope-revoke',occupancyId:id}));

      const second=await open(h.bundleId);
      f.knobs.occupancies.set(id,true);
      f.advance(11_000);
      await expect(open(c.bundleId)).rejects.toThrow('직접 하기');
      expect((await managed(f)).scoped.applicationClaims).toEqual(expect.arrayContaining([
        expect.objectContaining({id,bundleId:c.bundleId,state:'person'}),
        expect.objectContaining({bundleId:h.bundleId,state:'agent'}),
      ]));
      await second.observe();
      second.release();
      await f.runtime.manage({operation:'scope-application-release',id});
      expect(f.sent).toContainEqual({operation:'scope-release-application',occupancyId:id,takeBack:false});
    }finally{f.close();}
  });

  test('restarting the runtime preserves occupancy and requires the person to release before reassignment',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'atz-computer-use-claim-')),path=join(dir,'recovery.sqlite');
    const c={...app,bundleId:'com.openai.codex'};
    const boot=()=>{
      const f=fixture(undefined,undefined,{},path);
      f.knobs.standingScopes=['application','desktop'];
      f.knobs.applications=[c];
      return f;
    };
    try{
      const first=boot();
      let claimId:string;
      try{
        const control=await first.runtime.liveApplicationInput('phone-one',c.bundleId,()=>true);
        claimId=(await managed(first)).scoped.applicationClaims[0].id;
        control.release();
      }finally{first.close();}
      const restarted=boot();
      try{
        const pending=(await managed(restarted)).scoped;
        expect(pending.grants).toEqual([]);
        expect(pending.applicationClaims).toMatchObject([{id:claimId,source:'live',state:'awaiting-grant'}]);
        await expect(restarted.runtime.liveApplicationInput('phone-one',c.bundleId,()=>true)).rejects.toThrow('점유 중');
        expect(restarted.requests).toHaveLength(0);
        await restarted.runtime.manage({operation:'scope-application-take-back',id:claimId});
        expect((await managed(restarted)).scoped.applicationClaims).toMatchObject([{id:claimId,state:'person'}]);
        await restarted.runtime.manage({operation:'scope-application-release',id:claimId});
        expect((await managed(restarted)).scoped.applicationClaims).toEqual([]);
        const next=await restarted.runtime.liveApplicationInput('phone-two',c.bundleId,()=>true);
        expect(restarted.requests).toHaveLength(1);
        next.release();
      }finally{restarted.close();}
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

  test('an idle USE app grant does not transfer to another USE connection or Live',async()=>{
    const f=fixture(),one='1'.repeat(64),two='2'.repeat(64);
    f.knobs.standingScopes=['application','desktop'];
    f.knobs.applications=[app];
    const request=(instance:string)=>f.runtime.agent(instance,'claude-code',{operation:'scope-request-access',applicationBundleId:app.bundleId});
    try{
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:appScope});
      expect(await request(one)).toMatchObject({state:'granted'});
      // Keep the MCP connection alive while the application grant stays idle.
      for(let minute=0;minute<3;minute++){
        f.advance(60_000);
        await status(f,one);
      }
      expect(await request(two)).toMatchObject({state:'not-requested',applicationTarget:{state:'occupied'}});
      await expect(f.runtime.liveApplicationInput('phone',app.bundleId,()=>true)).rejects.toThrow('점유 중');
      expect(f.requests).toHaveLength(1);
      const {scoped}=await managed(f);
      expect(scoped.applicationClaims).toMatchObject([{bundleId:app.bundleId,source:'use',state:'agent'}]);
      expect(scoped.grants).toHaveLength(1);
      await f.runtime.manage({operation:'scope-revoke',id:scoped.grants[0].id});
      expect((await managed(f)).scoped.applicationClaims).toEqual([]);
      expect(await request(two)).toMatchObject({state:'granted'});
    }finally{f.close();}
  });

  test('a Hands launch keeps other Control callers from requesting access until it releases the reservation',async()=>{
    const f=fixture(undefined,undefined,{platform:'darwin'});
    try{
      f.knobs.standingScopes=['desktop'];
      const lease=await f.runtime.reserveLiveAppLaunch(()=>true);
      if(!lease||'refused' in lease)throw Error('expected a launch reservation');
      expect(lease.current()).toBe(true);
      expect(await f.runtime.reserveLiveAppLaunch(()=>true)).toEqual({refused:'another-launch'});
      await expect(ask(f,'a'.repeat(64))).rejects.toThrow('앱을 여는 중');
      expect(f.requests).toHaveLength(0);
      f.knobs.control='person';
      expect(await lease.verifyBackground()).toBe(false);
      expect(await lease.verify()).toBe(false);
      lease.release();
      expect(await f.runtime.reserveLiveAppLaunch(()=>true)).toEqual({refused:'person-control'});
      f.knobs.control=null;
      const next=await f.runtime.reserveLiveAppLaunch(()=>true);
      if(!next||'refused' in next)throw Error('expected a launch reservation after handback');
      expect(await next.verify()).toBe(true);
      next.release();
    }finally{f.close();}
  });

  test('a pending approval and an agent grant allow background launch but prevent raising, typing from a phone prevents neither',async()=>{
    const f=fixture(undefined,undefined,{platform:'darwin',
      remoteHumanInput:async()=>({session:'phone',lastInputAt:Date.now()})});
    const connection='a'.repeat(64);
    try{
      const typing=await f.runtime.reserveLiveAppLaunch(()=>true);
      if(!typing||'refused' in typing)throw Error('recent remote input must allow a background reservation');
      expect(await typing.verifyBackground()).toBe(true);
      // The raise itself waits for a pause in typing (macSetupEffects.ts), and Screen's input counts as typing there.
      expect(await typing.verify()).toBe(true);
      expect(typing.othersBusy()).toBe(false);
      typing.release();
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      expect(await ask(f,connection)).toMatchObject({state:'pending'});
      const pending=await f.runtime.reserveLiveAppLaunch(()=>true);
      if(!pending||'refused' in pending)throw Error('a pending approval must allow a background reservation');
      expect(await pending.verifyBackground()).toBe(true);
      expect(await pending.verify()).toBe(false);
      expect(pending.othersBusy()).toBe(true);
      f.answer('approved');
      expect((await status(f,connection)).grants).toHaveLength(1);
      f.knobs.control='agent';
      expect(pending.current()).toBe(true);
      expect(await pending.verifyBackground()).toBe(true);
      expect(await pending.verify()).toBe(false);
      pending.release();
      const granted=await f.runtime.reserveLiveAppLaunch(()=>true);
      if(!granted||'refused' in granted)throw Error('an active agent must allow a background reservation');
      expect(await granted.verifyBackground()).toBe(true);
      expect(await granted.verify()).toBe(false);
      granted.release();
    }finally{f.close();}
  });

  test('a launch is refused when stopped, cancelled, or Control cannot confirm a safe non-secure state',async()=>{
    const f=fixture(undefined,undefined,{platform:'darwin'});
    try{
      let allowed=true;
      const lease=await f.runtime.reserveLiveAppLaunch(()=>allowed);
      if(!lease||'refused' in lease)throw Error('expected a launch reservation');
      f.knobs.secureInput=true;
      expect(await lease.verifyBackground()).toBe(false);
      lease.release();
      expect(await f.runtime.reserveLiveAppLaunch(()=>true)).toEqual({refused:'secure-input'});
      f.knobs.secureInput=false;
      f.knobs.paused=true;
      expect(await f.runtime.reserveLiveAppLaunch(()=>true)).toEqual({refused:'person-control'});
      f.knobs.paused=false;
      f.knobs.control='halted';
      expect(await f.runtime.reserveLiveAppLaunch(()=>true)).toEqual({refused:'person-control'});
      f.knobs.control=null;
      f.knobs.beforeScopeStatus=async()=>{allowed=false;};
      expect(await f.runtime.reserveLiveAppLaunch(()=>allowed)).toEqual({refused:'cancelled'});
      f.knobs.beforeScopeStatus=async()=>{throw Error('Control went away');};
      expect(await f.runtime.reserveLiveAppLaunch(()=>true)).toEqual({refused:'control-unavailable'});
    }finally{f.close();}
  });

  test('Live can launch a named app under a desktop-only standing allowance',async()=>{
    const f=fixture(undefined,undefined,{platform:'darwin'}),bundleId='com.citrolabs.ego.lite';
    let active=true;
    const launch=()=>f.runtime.liveAppLaunchAccess(bundleId,()=>active);
    try{
      expect((await launch())()).toBe(false);
      f.knobs.standingScopes=['desktop'];
      f.advance(11_000);
      const allowed=await launch();
      expect(allowed()).toBe(true);
      active=false;
      expect(allowed()).toBe(false);
      active=true;
      f.knobs.paused=true;
      f.advance(11_000);
      expect((await launch())()).toBe(false);
      f.knobs.paused=false;
      f.knobs.secureInput=true;
      f.advance(11_000);
      expect((await launch())()).toBe(false);
      expect(f.requests).toHaveLength(0);
    }finally{f.close();}
  });

  test('Live preserves a fixed app scope, a paused allowance and ambiguous app instances',async()=>{
    const f=fixture(),c={...app,bundleId:'com.openai.codex'},another={...c,pid:576};
    f.knobs.applications=[c,another];
    try{
      f.knobs.standingScopes=['desktop'];
      await expect(f.runtime.liveApplicationInput('phone-one',c.bundleId,()=>true)).rejects.toThrow('대상 앱');
      expect(f.sent.filter(r=>r.operation==='scope-catalog')).toHaveLength(0);
      f.knobs.standingScopes=['application','desktop'];
      f.knobs.paused=true;
      f.advance(11000);
      await expect(f.runtime.liveApplicationInput('phone-one',c.bundleId,()=>true)).rejects.toThrow('대상 앱');
      expect(f.requests).toHaveLength(0);
      f.knobs.paused=false;
      f.advance(11000);
      await expect(f.runtime.liveApplicationInput('phone-one',c.bundleId,()=>true)).rejects.toThrow('원래 앱 창');
      expect(f.requests).toHaveLength(0);
      const exactApp=await f.runtime.liveApplicationInput('phone-one',c.bundleId,()=>true,pid=>pid===another.pid);
      expect(f.requests[0].scope).toEqual({kind:'application',application:another});
      exactApp.release();
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:appScope});
      await expect(f.runtime.liveApplicationInput('phone-one',c.bundleId,()=>true)).rejects.toThrow('대상 앱');
      expect(f.requests).toHaveLength(1);
    }finally{f.close();}
  });

  test('Live automatic model selection claims a private standing app grant through the runtime',async()=>{
    const c={...app,bundleId:'com.openai.codex'};
    const plan={current:{model:'GPT-6.2 Sol',modelId:'gpt-6.2-sol',effort:'low'},
      selection:{model:'GPT-6.2 Astra',modelId:'gpt-6.2-astra',effort:'high' as const},reason:'standard' as const};
    const f=fixture(undefined,undefined,{platform:'darwin',bindCodexTurn:async()=>({
      sessionId:'fixture-codex',starting:{turnId:'first-turn',model:plan.current.modelId,effort:'low',observedAt:0},
      planAutomatic:()=>plan,mark:()=>()=>({state:'awaiting-next-request'}),
    }),modelAuto:()=>true});
    let jobId='',active=true;
    const helper='4'.repeat(64);
    f.runtime.setEffortHelper({dispatch:async job=>{jobId=job.jobId;return 'sent';},ensure:async()=>null,stop:async()=>{},status:()=>null,unavailable:()=>null});
    f.knobs.standingScopes=['application','desktop'];
    f.knobs.applications=[c];
    try{
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      const queued=await f.runtime.queueLiveCodexAutomatic('phone-one','fixture conversation','fixture-codex','auto-standing-grant','검증 요청',()=>active);
      expect(queued?.plan).toEqual(plan);
      const seen=await f.runtime.agent(helper,'workroom-helper',{operation:'effort-claim',jobId});
      expect(seen).toMatchObject({task:{requestId:jobId,requested:'high'},observation:{scope:{kind:'application',application:c}}});
      expect(seen.grants).toBeUndefined();
      expect((await status(f,helper)).grants).toEqual([]);
      expect(f.requests.map(r=>r.scope)).toEqual([{kind:'application',application:c}]);
      const nativeGrant=f.requests[0]?.caller.sessionId;
      expect(f.sent.find(r=>r.operation==='scope-observe')?.caller.sessionId).toBe(nativeGrant);
      active=false;
      expect(queued?.read()).toMatchObject({state:'cancelled',reason:'live-ended',actions:0});
      expect(f.sent.some(r=>r.operation==='scope-revoke'&&r.caller.sessionId===nativeGrant)).toBe(true);
      await expect(f.runtime.liveApplicationInput('phone-two',c.bundleId,()=>true)).rejects.toThrow('점유 중');
      const composer=await f.runtime.liveApplicationInput('phone-one',c.bundleId,()=>true);
      expect(f.requests[1]?.caller.sessionId).not.toBe(nativeGrant);
      composer.release();
    }finally{f.close();}
  });

  // 「모델 자동」 off (the default): Live Codex automatic keeps the model. A plan that would still move it is not queued,
  // and a switch turned off after queueing ends the job at the claim, before any click.
  test('Live automatic model selection obeys 「모델 자동」 at the plan and at the claim',async()=>{
    const c={...app,bundleId:'com.openai.codex'};
    const current={model:'GPT-6.2 Sol',modelId:'gpt-6.2-sol',effort:'low'};
    const moving={current,selection:{model:'GPT-6.2 Astra',modelId:'gpt-6.2-astra',effort:'high' as const},reason:'standard' as const};
    const keeping={current,selection:{model:current.model,modelId:current.modelId,effort:'high' as const},reason:'standard' as const};
    let modelAuto=false;const asked:(boolean|undefined)[]=[];let ignoreFlag=false;
    const f=fixture(undefined,undefined,{platform:'darwin',bindCodexTurn:async()=>({
      sessionId:'fixture-codex',starting:{turnId:'first-turn',model:current.modelId,effort:'low',observedAt:0},
      planAutomatic:(_task:string,allowModel?:boolean)=>{asked.push(allowModel);return allowModel||ignoreFlag?moving:keeping;},
      mark:()=>()=>({state:'awaiting-next-request'}),
    }),modelAuto:()=>modelAuto});
    const jobs:string[]=[];
    f.runtime.setEffortHelper({dispatch:async job=>{jobs.push(job.jobId);return 'sent';},ensure:async()=>null,stop:async()=>{},status:()=>null,unavailable:()=>null});
    f.knobs.standingScopes=['application','desktop'];
    f.knobs.applications=[c];
    try{
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      modelAuto=true;
      const on=await f.runtime.queueLiveCodexAutomatic('phone-one','fixture conversation','fixture-codex','auto-on-then-off','검증 요청',()=>true);
      expect(on?.plan).toEqual(moving);
      expect(jobs).toHaveLength(1);
      modelAuto=false;
      const claimed=await f.runtime.agent('5'.repeat(64),'workroom-helper',{operation:'effort-claim',jobId:jobs[0]});
      expect(claimed).toMatchObject({helperJob:{state:'cancelled',reason:'model-auto-off'}});
      expect(on?.read()).toMatchObject({state:'cancelled',reason:'model-auto-off',actions:0});
      asked.length=0;
      const off=await f.runtime.queueLiveCodexAutomatic('phone-two','other conversation','fixture-codex','auto-off-effort-only','검증 요청',()=>true);
      expect(asked).toEqual([false]);
      expect(off?.plan.selection).toEqual(keeping.selection);
      ignoreFlag=true;
      expect(await f.runtime.queueLiveCodexAutomatic('phone-three','third conversation','fixture-codex','auto-off-ignored-flag','검증 요청',()=>true)).toBeNull();
      expect(f.sent.some(r=>r.operation==='scope-click')).toBe(false);
    }finally{f.close();}
  });

  test('Codex cannot submit into its own host app even when that app is selected',async()=>{
    const applicationBundleId='com.openai.codex';
    const f=fixture({state:'known',bundleIds:[applicationBundleId]});
    const target=(operation:string)=>f.runtime.agent('a'.repeat(64),'codex-mcp-client',{operation,applicationBundleId});
    try{
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:{kind:'application',application:{...app,bundleId:applicationBundleId}}});
      expect(await target('scope-status')).toMatchObject({applicationTarget:{state:'own-host'},grants:[]});
      expect(await target('scope-request-access')).toMatchObject({state:'not-requested',applicationTarget:{state:'own-host'}});
      expect(f.requests).toHaveLength(0);
    }finally{f.close();}
  });

  test('an approval waiting on another scope is never returned as this app’s approval',async()=>{
    const f=fixture(),instance='b'.repeat(64),applicationBundleId=app.bundleId;
    const target=(operation:string)=>f.runtime.agent(instance,'claude-code',{operation,applicationBundleId});
    try{
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:appScope});
      const {connection}=await status(f,instance);
      await f.runtime.manage({operation:'scope-request-approval',connectionId:connection.id,scope:desktop,label:'별도 승인'});
      expect(await target('scope-status')).toMatchObject({applicationTarget:{state:'other-approval-pending'}});
      expect(await target('scope-request-access')).toMatchObject({state:'not-requested',applicationTarget:{state:'other-approval-pending'}});
      expect(f.requests.map(request=>request.scope)).toEqual([desktop]);
    }finally{f.close();}
  });

  test('a change of scope during the native readiness read prevents the approval request',async()=>{
    const f=fixture();
    try{
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:appScope});
      let reads=0;
      f.knobs.beforeScopeStatus=async()=>{
        if(++reads===2)await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      };
      await expect(f.runtime.agent('a'.repeat(64),'claude-code',{
        operation:'scope-request-access',applicationBundleId:app.bundleId,
      })).rejects.toThrow('범위가 바뀌었습니다');
      expect(f.requests).toHaveLength(0);
    }finally{f.close();}
  });

  test('one waiting request at a time, and a declined connection waits a minute before asking again',async()=>{
    const f=fixture();try{
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      await ask(f,'4'.repeat(64),'claude-code');
      await expect(ask(f,'5'.repeat(64),'codex-mcp-client')).rejects.toThrow('대기 중');
      expect(f.requests).toHaveLength(1);
      f.answer('denied');
      await expect(ask(f,'4'.repeat(64),'claude-code')).rejects.toThrow('다시 요청하지 마세요');
      expect(f.requests).toHaveLength(1);
      // Another connection is not held back by the first one's interval.
      expect((await ask(f,'5'.repeat(64),'codex-mcp-client')).state).toBe('pending');
      expect(f.requests).toHaveLength(2);expect(f.requests[1].label).toContain('codex-mcp-client');
      f.answer('denied');f.advance(61_000);
      expect((await ask(f,'4'.repeat(64),'claude-code')).state).toBe('pending');
      expect(f.requests).toHaveLength(3);
    }finally{f.close();}
  });

  // 2026-11-07: the status said «request-access를 한 번 보내세요» while an unreviewed result made it refuse, and the person
  // cleared a review for an AI that meant to drive Jump Desktop — never a target. 2026-11-18, the person's decision: the
  // grant is the consent, so an unknown result no longer refuses request-access; the status names it and the next observe settles it.
  test('an unknown result: request-access still goes through and the status names where it was and the supported viewers',async()=>{
    const f=fixture();try{
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      const clear=await status(f,'e'.repeat(64));
      expect(clear.guidance).toContain('grant가 없으면 request-access를 한 번 보내');
      expect(clear.guidance).toContain('Jump Desktop');expect(clear.guidance).not.toContain('결과를 모르는');
      expect(clear.guidance).toContain('AgentsToZ Viewer');
      expect(COMPUTER_USE_REMOTE_DESKTOP_CLIENTS).not.toContain('com.p5sys.jump.mac.viewer.web');
      for(const applicationBundleId of ['com.p5sys.jump.mac.viewer.web','com.intenet.agentstozbycs.viewer']){
        expect(await f.runtime.agent('e'.repeat(64),'claude-code',{operation:'scope-status',applicationBundleId}))
          .not.toMatchObject({applicationTarget:{state:'protected-app'}});
      }
      const broad=f.recovery.beginScope({scope:desktop,operation:'scope-click',requestId:'request_rec_0002',sessionId:'person',lane:'connection'});
      const named=await status(f,'e'.repeat(64));
      for(const words of ['결과를 모르는 이전 작업이 있습니다(전체 Mac)','다음 observe가 이 기록을 정리','이미 된 작업은 반복하지 마세요','grant가 없으면 request-access를 한 번 보내','Jump Desktop'])expect(named.guidance).toContain(words);
      expect(named.guidance).not.toContain('request-access가 거절됩니다');
      expect((await ask(f,'e'.repeat(64))).state).toBe('pending');expect(f.requests).toHaveLength(1);
      // Aimed inputs are named by their apps.
      f.recovery.reviewScope(broad);
      const aimed=['com.tinyspeck.slackmacgap','com.apple.Notes'].map((target,n)=>f.recovery.beginScope({scope:desktop,operation:'scope-act',requestId:`request_rec_000${n+3}`,sessionId:'person',lane:'connection',target}));
      expect((await status(f,'e'.repeat(64))).guidance).toContain('결과를 모르는 이전 작업이 있습니다(com.tinyspeck.slackmacgap, com.apple.notes)');
      for(const id of aimed)f.recovery.reviewScope(id);
      expect((await status(f,'e'.repeat(64))).guidance).not.toContain('결과를 모르는');
    }finally{f.close();}
  });

  test('a refusal before the request leaves starts no interval: asking again gets the real reason or goes through',async()=>{
    const f=fixture();try{
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      // A result nobody has looked at yet refuses nothing here (2026-11-18): the request goes out at once, exactly once.
      f.recovery.beginScope({scope:desktop,operation:'scope-click',requestId:'request_rec_0001',sessionId:'person',lane:'connection'});
      expect((await ask(f,'c'.repeat(64))).state).toBe('pending');expect(f.requests).toHaveLength(1);
    }finally{f.close();}
    const g=fixture();try{
      await g.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      // Control's Screen Recording is off: nothing reaches Control, and the person may switch it on and the AI ask at once.
      g.knobs.screenRecording=false;
      await expect(ask(g,'d'.repeat(64))).rejects.toThrow('화면 기록 권한');expect(g.knobs.attempts).toBe(0);
      g.knobs.screenRecording=true;
      // A request refused unsent (thrown or answered) was never shown either.
      g.knobs.delivery='not-sent';await expect(ask(g,'d'.repeat(64))).rejects.toThrow('전달이 미확인');
      g.knobs.delivery='answer-not-sent';await expect(ask(g,'d'.repeat(64))).rejects.toThrow('전달을 확인하지 못했습니다');
      g.knobs.delivery='ok';
      const asked=await ask(g,'d'.repeat(64));expect(asked.state).toBe('pending');expect(g.requests).toHaveLength(1);expect(g.knobs.attempts).toBe(3);
    }finally{g.close();}
    // An unread host for an app scope says so each time; it is never reported as a declined request.
    const h=fixture({state:'unknown',reason:'resolver-failed'});try{
      await h.runtime.manage({operation:'scope-access-set',enabled:true,scope:appScope});
      for(let i=0;i<2;i++)await expect(ask(h,'e'.repeat(64))).rejects.toThrow('확인하지 못해');
      expect(h.knobs.attempts).toBe(0);
    }finally{h.close();}
  });

  test('a request that may have reached Control keeps the interval, and two asks at once send one request',async()=>{
    const f=fixture();try{
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      // Lost on the way: it may have reached Control, so it is never followed by a fresh request inside the interval.
      f.knobs.delivery='unknown';
      await expect(ask(f,'f'.repeat(64))).rejects.toThrow('전달이 미확인');
      f.knobs.delivery='ok';
      await expect(ask(f,'f'.repeat(64))).rejects.toThrow('다시 요청하지 마세요');
      expect(f.knobs.attempts).toBe(1);
      f.advance(61_000);
      expect((await ask(f,'f'.repeat(64))).state).toBe('pending');expect(f.knobs.attempts).toBe(2);
    }finally{f.close();}
    const g=fixture();try{
      await g.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      await status(g,'0'.repeat(64));await status(g,'1'.repeat(64));
      const both=await Promise.allSettled([ask(g,'0'.repeat(64)),ask(g,'1'.repeat(64),'codex-mcp-client'),ask(g,'0'.repeat(64))]);
      expect(g.requests).toHaveLength(1);
      for(const r of both)if(r.status==='rejected')expect(String(r.reason)).not.toContain('다시 요청하지 마세요');
      expect(both.some(r=>r.status==='fulfilled'&&r.value.state==='pending')).toBe(true);
    }finally{g.close();}
  });

  test('while one AI holds control another is refused, and off ends grants and waiting requests at once',async()=>{
    const f=fixture();try{
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      const holder=(await status(f,'6'.repeat(64))).connection;
      await ask(f,'6'.repeat(64));f.answer('approved');expect((await status(f,'6'.repeat(64))).grants).toHaveLength(1);
      await expect(ask(f,'7'.repeat(64),'codex-mcp-client')).rejects.toThrow('사용 중');
      const off:any=await f.runtime.manage({operation:'scope-access-set',enabled:false});expect(off.access).toEqual({enabled:false});
      await tick();
      expect((await status(f,'6'.repeat(64))).grants).toHaveLength(0);
      expect(f.sent.some(b=>b.operation==='scope-revoke-session'&&b.sessionId===holder.id)).toBe(true);
      // The connection itself stays: after the person switches on again, the same AI can ask (no interval carried over).
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      expect((await ask(f,'6'.repeat(64))).state).toBe('pending');
      await f.runtime.manage({operation:'scope-access-set',enabled:false});await tick();
      expect((await managed(f)).scoped.pending).toHaveLength(0);
    }finally{f.close();}
  });

  test('an approval lasts until it is ended: no 10-minute or one-day end; a lapsed connection ends it',async()=>{
    const f=fixture();try{
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      const conn=(await status(f,'b'.repeat(64))).connection;
      await ask(f,'b'.repeat(64));f.answer('approved');
      const granted=(await status(f,'b'.repeat(64))).grants;expect(granted).toHaveLength(1);
      // Without stepping, a 30-day setTimeout would fire at once (it overflows 32 bits) and end the grant here.
      await tick();expect((await managed(f)).scoped.grants).toHaveLength(1);
      // An AI that keeps its connection: a heartbeat a minute renews the 75 s lease for more than a day.
      for(let minute=0;minute<26*60;minute++){f.advance(60_000);await f.runtime.agent('b'.repeat(64),'claude-code',{operation:'heartbeat'});}
      f.runtime.reap();
      const later=await status(f,'b'.repeat(64));
      expect(later.connection.id).toBe(conn.id);expect(later.grants).toHaveLength(1);expect(later.grants[0].grant).toBe(granted[0].grant);
      expect(f.requests).toHaveLength(1);
      // The connection ends when its lease lapses, and the grant goes with it; Control is told.
      f.advance(76_000);f.runtime.reap();await tick();
      expect((await managed(f)).scoped.grants).toHaveLength(0);
      expect(f.sent.some(b=>b.operation==='scope-revoke-session'&&b.sessionId===conn.id)).toBe(true);
    }finally{f.close();}
  });

  test('a different scope ends what the old scope allowed; the same scope keeps it',async()=>{
    const f=fixture();try{
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      await ask(f,'8'.repeat(64));f.answer('approved');expect((await status(f,'8'.repeat(64))).grants).toHaveLength(1);
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      expect((await status(f,'8'.repeat(64))).grants).toHaveLength(1);
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:appScope});await tick();
      expect((await status(f,'8'.repeat(64))).grants).toHaveLength(0);
      expect((await managed(f)).access).toEqual({enabled:true,scope:appScope});
      expect((await ask(f,'8'.repeat(64))).state).toBe('pending');
      expect(f.requests.at(-1).scope).toEqual(appScope);expect(f.requests.at(-1).label).toContain('com.apple.calculator');
    }finally{f.close();}
  });

  test('protected apps cannot be switched on, and an app scope never covers the asking AI\'s own host app',async()=>{
    const f=fixture({state:'known',bundleIds:['com.apple.calculator']});try{
      for(const bundleId of ['com.intenet.agentstozbycs','com.apple.systempreferences'])
        await expect(f.runtime.manage({operation:'scope-access-set',enabled:true,scope:{kind:'application',application:{...app,bundleId}}})).rejects.toThrow();
      expect((await managed(f)).access).toEqual({enabled:false});
      await expect(f.runtime.manage({operation:'scope-access-set',enabled:true})).rejects.toThrow();
      await expect(f.runtime.manage({operation:'scope-access-set',enabled:'yes',scope:desktop})).rejects.toThrow();
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:appScope});
      // Refused before it leaves, so asking again names the same reason rather than a declined request.
      for(let i=0;i<2;i++)await expect(ask(f,'9'.repeat(64))).rejects.toThrow('자기 호스트');
      expect(f.requests).toHaveLength(0);expect(f.knobs.attempts).toBe(0);
    }finally{f.close();}
  });

  test('an unread host is named as such in the label and still needs the person',async()=>{
    const f=fixture({state:'unknown',reason:'resolver-failed'});try{
      await f.runtime.manage({operation:'scope-access-set',enabled:true,scope:desktop});
      await ask(f,'a'.repeat(64),'some-client');
      expect(f.requests[0].label).toContain('some-client · 실행 앱 미확인 · 전체 Mac');
    }finally{f.close();}
  });
});
