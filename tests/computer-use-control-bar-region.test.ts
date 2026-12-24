import {expect,test} from 'bun:test';
import {generateKeyPairSync,sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {ComputerUseRuntime} from '../src/computerUseRuntime';
import {ComputerUseRecovery} from '../src/computerUseRecovery';
import {computerScopeApprovalBytes} from '../src/computerUseScopeApproval';
import {COMPUTER_USE_SCOPE_OPERATIONS,COMPUTER_USE_SCOPE_PERMISSIONS} from '../src/computerUseScopeProtocol';
import {CONTROL_BAR_NOTE,controlBarRegion} from '../src/computerUseScopeHost';

// Live 2026-12-01: Control's 「AZ use」 bar (528×52, bottom centre) covered Antigravity's pickers, captures leave it out,
// and the click came back protected-target. Control now names the bar's area in each observation and moves the bar
// before a pointer action lands on it.
const displays=new Map([['display_main',{width:1600,height:900}]]);

test('a well-formed bar region is passed to the AI with a plain note',()=>{
  expect(controlBarRegion(undefined,displays)).toBeUndefined();
  const region=controlBarRegion({displayId:'display_main',x:536,y:760,width:528,height:52},displays);
  expect(region).toEqual({displayId:'display_main',x:536,y:760,width:528,height:52,note:CONTROL_BAR_NOTE});
  expect(CONTROL_BAR_NOTE).toContain('AZ use');expect(CONTROL_BAR_NOTE).toContain('비켜');expect(CONTROL_BAR_NOTE).toContain('protected-target');
});

test('a malformed bar region fails the observation',()=>{
  for(const bad of [
    {displayId:'display_other',x:536,y:760,width:528,height:52},
    {displayId:'display_main',x:536,y:760,width:528},
    {displayId:'display_main',x:536,y:760,width:528,height:52,extra:1},
    {displayId:'display_main',x:-1,y:760,width:528,height:52},
    {displayId:'display_main',x:1200,y:760,width:528,height:52},
    {displayId:'display_main',x:536,y:760,width:0,height:52},
    {displayId:'display_main',x:536,y:Number.NaN,width:528,height:52},
    null,'bar',
  ])expect(()=>controlBarRegion(bad,displays)).toThrow('제어 막대');
});

for(const sent of [true,false])test(`observe ${sent?'carries':'leaves out'} the bar region ${sent?'Control sent':'when Control sent none'}`,async()=>{
  const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=key.publicKey.export({format:'jwk'}),point=Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]);
  const owner={pid:42,start:'1234'},scope={kind:'desktop'},recovery=new ComputerUseRecovery(':memory:');let pending:any;
  const channel={available:true,dispose(){},retire(_body:any){},async request(body:any):Promise<any>{
    if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations:[...COMPUTER_USE_SCOPE_OPERATIONS],accessibility:true,screenRecording:true,secureInput:false,owner};
    if(body.operation==='scope-request-approval'){pending={...body,owner};return {success:true,state:'pending'};}
    if(body.operation==='scope-approval-status'){const p={version:2,approvalId:pending.approvalId,scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS],caller:pending.caller,owner,issuedAt:Date.now(),expiresAt:pending.expiresAt};return {success:true,state:'approved',approval:{...p,signature:sign('sha256',computerScopeApprovalBytes(p as any),key.privateKey).toString('base64')},helperPublicKey:point.toString('base64')};}
    if(body.operation==='scope-open-grant')return {success:true,bound:true,grant:'b'.repeat(32),expiresAt:Date.now()+590000,scopeProtocolVersion:2,operations:[...COMPUTER_USE_SCOPE_OPERATIONS],scope,permissions:[...COMPUTER_USE_SCOPE_PERMISSIONS]};
    if(body.operation==='scope-observe')return {success:true,snapshotId:'native_snapshot_1',scope,applications:[],displays:[{id:'display_main',originX:0,originY:0,width:1600,height:900,scale:2,rotation:0}],foreground:null,
      ...(sent?{controlBar:{displayId:'display_main',x:536,y:760,width:528,height:52}}:{})};
    return {success:true};
  }};
  const runtime=new ComputerUseRuntime(channel,recovery),instance=(sent?'5':'4').repeat(64);
  try{
    const initial=await runtime.agent(instance,'Codex',{operation:'scope-status'});
    await runtime.manage({operation:'scope-request-approval',connectionId:initial.connection.id,scope,label:'fixture scope'});
    const {grant,epoch}=(await runtime.agent(instance,'Codex',{operation:'scope-status'})).grants[0];
    const seen=await runtime.agent(instance,'Codex',{operation:'scope-observe',grant,epoch});
    if(sent)expect(seen.observation.controlBar).toEqual({displayId:'display_main',x:536,y:760,width:528,height:52,note:CONTROL_BAR_NOTE});
    else expect('controlBar'in seen.observation).toBe(false);
  }finally{runtime.dispose();recovery.close();}
});

// The native side: the bar steps aside before a pointer action and an observation names its region. The guard itself is
// unchanged: a point still on the bar resolves to Control and is refused.
test('Control moves its bar before pointer input and reports its region without relaxing the point guard',()=>{
  const session=readFileSync(new URL('../native/computer-use/Sources/ComputerUseEngine/ScopedNativeSession.swift',import.meta.url),'utf8');
  const guard=readFileSync(new URL('../native/computer-use/Sources/ComputerUseEngine/ScopedOSGuard.swift',import.meta.url),'utf8');
  const bar=readFileSync(new URL('../native/computer-use/Sources/AgentsToZControl/ControlBar.swift',import.meta.url),'utf8');
  const yieldAt=session.indexOf('ScopedOwnStatusWindows.yieldBar(pointerPath)');
  const pointValidationAt=session.indexOf('ScopedOSGuard.pointTargetIdentity(at: point, requireIdle: false)',yieldAt);
  const presentAt=session.indexOf('present(.point(point, target.pid))',pointValidationAt);
  const releaseShieldAt=session.indexOf('ScopedOwnStatusWindows.passPointer(pointerPath)',presentAt);
  expect(yieldAt).toBeGreaterThan(0);
  expect(pointValidationAt).toBeGreaterThan(yieldAt);
  expect(presentAt).toBeGreaterThan(pointValidationAt);
  expect(releaseShieldAt).toBeGreaterThan(presentAt);
  expect(session).toContain('extra["controlBar"]');
  expect(bar).toContain('ScopedOwnStatusWindows.yieldBar =');expect(bar).toContain('ScopedOwnStatusWindows.barFrame =');
  // The bar is never registered as click-through: a point on it is Control's, and Control is a protected target.
  expect(guard).toContain('throw ControlError.refuse("protected-target")');
  expect(bar).not.toMatch(/panel\.ignoresMouseEvents\s*=\s*true/);
});
