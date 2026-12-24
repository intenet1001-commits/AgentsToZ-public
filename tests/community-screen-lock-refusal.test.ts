import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {createMacScreenLockProbe,screenLockedFromIoreg} from '../src/macScreenLock';
import {CommunityComponentError,NativeCommunityComponentIdentity} from '../src/communityComponentIdentity';
import {communityStageFailureCode} from '../src/communityControlFailure';
import {communityControlFailureText,communityControlSentences,communityControlSettledSentences} from '../src/communityControlFailureText';
import {communityFailureOnPhone} from '../src/remoteControlScreenText';

// iPhone QA 2026-11-10 (H1): every community tab on the phone failed 15/15 with 「…Control이 커뮤니티 요청을 받지 않았습니다.
// Control이 켜져 있는지 확인하세요.」 while Control was running. 1호 logged `sign:community-authorization-refused`: Control's
// catch-all when its Secure-Enclave key (WhenUnlockedThisDeviceOnly) cannot sign — the Mac's screen was locked.

// The shape `ioreg -n Root -d1` prints (one long IOConsoleUsers line; other keys trimmed).
const ioreg=(sessions:string[])=>[
  '+-o Root  <class IORegistryEntry, id 0x100000100, retain 31>',
  '    {',
  '      "IOKitBuildVersion" = "Darwin Kernel Version 25.5.0"',
  `      "IOConsoleUsers" = (${sessions.join(',')})`,
  '      "IORegistryPlanes" = {"IOService"="IOService"}',
  '    }',
].join('\n');
const session=(uid:number,extra='')=>`{"kCGSSessionOnConsoleKey"=Yes,"kSCSecuritySessionID"=100015,"kCGSSessionUserIDKey"=${uid},"kCGSessionLoginDoneKey"=Yes${extra}}`;
const LOCKED=',"CGSSessionScreenIsLocked"=Yes,"CGSSessionScreenLockedTime"=1762750000';

describe('the screen-lock read', () => {
  test('names this user\'s console session as locked only when macOS wrote the lock key into it', () => {
    expect(screenLockedFromIoreg(ioreg([session(501,LOCKED)]),501)).toBe(true);
    expect(screenLockedFromIoreg(ioreg([session(501)]),501)).toBe(false);
    // Another user's lock (fast user switching) is not this user's, and uid 50 is not uid 501.
    expect(screenLockedFromIoreg(ioreg([session(502,LOCKED),session(501)]),501)).toBe(false);
    expect(screenLockedFromIoreg(ioreg([session(501,LOCKED)]),50)).toBeNull();
    // Unknown stays unknown: no session for us, no console line, no text.
    expect(screenLockedFromIoreg(ioreg([session(502,LOCKED)]),501)).toBeNull();
    expect(screenLockedFromIoreg('+-o Root\n    {}\n',501)).toBeNull();
    expect(screenLockedFromIoreg(null,501)).toBeNull();
    expect(screenLockedFromIoreg(ioreg([session(501,LOCKED)]),-1)).toBeNull();
  });

  test('reads at most one ioreg at a time, reuses its answer, and says unknown off macOS or on any failure', async () => {
    let runs=0,clock=0,text:string|null=ioreg([session(501,LOCKED)]);
    let release:(()=>void)|null=null;
    const run=async()=>{runs++;await new Promise<void>(resolve=>{release=resolve;});return text;};
    const probe=createMacScreenLockProbe({run,uid:501,platform:'darwin',now:()=>clock,cacheMs:10_000});
    const both=Promise.all([probe(),probe()]);
    await Promise.resolve();release!();
    expect(await both).toEqual([true,true]);expect(runs).toBe(1);
    clock=9_999;expect(await probe()).toBe(true);expect(runs).toBe(1);
    clock=10_000;text=ioreg([session(501)]);const fresh=probe();await Promise.resolve();release!();
    expect(await fresh).toBe(false);expect(runs).toBe(2);

    let called=false;
    expect(await createMacScreenLockProbe({run:async()=>{called=true;return ioreg([session(501,LOCKED)]);},uid:501,platform:'linux'})()).toBeNull();
    expect(called).toBe(false);
    expect(await createMacScreenLockProbe({run:async()=>{throw Error('ioreg missing');},uid:501,platform:'darwin'})()).toBeNull();
    expect(await createMacScreenLockProbe({run:async()=>null,uid:501,platform:'darwin'})()).toBeNull();
  });
});

describe('Control\'s signature refusal is said as what it is', () => {
  const refusal=async(code:string,screenLocked:()=>Promise<boolean|null>)=>{
    let probed=0;
    const identity=new NativeCommunityComponentIdentity({verifiedMain:true,request:async()=>({success:false,halted:false,code})},
      undefined,undefined,async()=>{probed++;return screenLocked();});
    const error=await identity.context().then(()=>null,e=>e);
    expect(error).toBeInstanceOf(CommunityComponentError);
    return {reason:error.reason,native:error.native,code:communityStageFailureCode('identity',error),probed};
  };

  test('a locked screen is named only when the read says locked; otherwise Control is on and did not sign', async () => {
    expect(await refusal('community-authorization-refused',async()=>true)).toEqual(
      {reason:'screen-locked',native:'context:community-authorization-refused',code:'COMMUNITY_COMPONENT_SCREEN_LOCKED',probed:1});
    for(const read of [async()=>false,async()=>null,async()=>{throw Error('probe broke');}] as (()=>Promise<boolean|null>)[]) {
      expect(await refusal('community-authorization-refused',read)).toEqual(
        {reason:'signature-refused',native:'context:community-authorization-refused',code:'COMMUNITY_COMPONENT_SIGNATURE_REFUSED',probed:1});
    }
    // Any other Control answer keeps the old classification, and the screen is not even read for it.
    for(const code of ['community-not-enrolled','native-outcome-unknown','community-authorization-refused-later']) {
      expect(await refusal(code,async()=>true)).toEqual({reason:'refused',native:`context:${code}`,code:'COMMUNITY_COMPONENT_REFUSED',probed:0});
    }
  });

  test('neither new sentence tells the person to check that Control is on, and only the lock sentence claims a lock', () => {
    const locked=communityControlFailureText('COMMUNITY_COMPONENT_SCREEN_LOCKED')!,refused=communityControlFailureText('COMMUNITY_COMPONENT_SIGNATURE_REFUSED')!;
    for(const said of [locked,refused]) {
      expect(said).not.toContain('켜져 있는지 확인');
      // Old phones show a Mac sentence as it came: 「이 기기」 there reads as the phone.
      expect(said).not.toContain('이 기기');
      expect(said).toContain('이 Mac');
    }
    expect(locked).toContain('화면이 잠겨 있어');expect(locked).toContain('잠금을 푼 뒤');
    expect(refused).not.toContain('잠겨 있어');expect(refused).toContain('켜져 있지만');
    expect(refused).toContain('화면이 잠겨 있으면');expect(refused).toContain('「커뮤니티 기기 등록·승인」');
  });

  test('the phone says both from its own side, naming the connected Mac', () => {
    const sentences=communityControlSentences(),names={mac:'아젠투지 1호',peer:'아젠투지2호'};
    expect(communityFailureOnPhone(communityControlFailureText('COMMUNITY_COMPONENT_SCREEN_LOCKED')!,names,sentences))
      .toBe('연결한 Mac(아젠투지 1호)의 화면이 잠겨 있어 AgentsToZ Control이 커뮤니티 요청에 서명하지 못했습니다. 그 Mac의 잠금을 푼 뒤 다시 시도하세요.');
    const refused=communityFailureOnPhone(communityControlFailureText('COMMUNITY_COMPONENT_SIGNATURE_REFUSED')!,names,sentences);
    expect(refused).toStartWith('연결한 Mac(아젠투지 1호)의 AgentsToZ Control이 켜져 있지만 커뮤니티 요청에 서명하지 않았습니다.');
    expect(refused).not.toContain('켜져 있는지 확인');
  });
});

// R2 (1호, 2026-11-10): Control restarted into an update while the Mac was locked, its first keychain read failed with
// -25308, and it answered `storeAvailable:false` for hours. The sidecar said 「이 기기를 등록하세요」 though the registration
// was intact. An unreadable store is said as a lock (screen locked) or as "reopen Control" (not locked), never as enrollment.
describe('a Control that could not read its own store is not told to register again', () => {
  const authority={origin:'https://fixture.workers.dev',issuerPublicKey:'BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8',profileId:'51c574e8-2109-4065-92e0-66523c206fe8'};
  const binding={agentDeviceId:'7c9e6679-7425-40de-944b-e07fc1f90ae7',candidatePrepared:true,capabilities:['agent.communicate'],communityId:'16fd2706-8baf-433b-82eb-8c7fada847da',
    controlKey:authority.issuerPublicKey,deviceId:'0f8fad5b-d9cb-469f-a165-70867728950e',enrollmentId:'886313e1-3b8a-4372-9b90-0c9aee199e5d',localOff:false,profileId:authority.profileId,revision:3};
  const status=(fields:Record<string,unknown>)=>({success:true,halted:false,communityProtocolVersion:3,configured:true,storeAvailable:true,authority,binding,...fields});
  const outcome=async(reply:Record<string,unknown>,screenLocked:boolean|null)=>{
    let probed=0;
    const identity=new NativeCommunityComponentIdentity({verifiedMain:true,request:async()=>reply},undefined,undefined,async()=>{probed++;return screenLocked;});
    const error=await identity.context().then(()=>null,e=>e);
    if(!error)return {reason:'none',probed};
    expect(error).toBeInstanceOf(CommunityComponentError);
    return {reason:error.reason,native:error.native,code:communityStageFailureCode('identity',error),message:error.message,probed};
  };

  test('storeAvailable:false with the screen locked is the screen lock', async () => {
    for(const fields of [{storeAvailable:false,binding:null},{storeAvailable:false}])
      expect(await outcome(status(fields),true)).toEqual({reason:'screen-locked',native:'registration:store-unavailable',code:'COMMUNITY_COMPONENT_SCREEN_LOCKED',message:'native component refused',probed:1});
  });

  test('storeAvailable:false with the screen not locked, or unknown, says reopen Control, not register', async () => {
    for(const locked of [false,null])
      for(const fields of [{storeAvailable:false,binding:null},{storeAvailable:false}]) {
        const said=await outcome(status(fields),locked);
        expect(said).toEqual({reason:'store-unreadable',native:'registration:store-unavailable',code:'COMMUNITY_COMPONENT_STORE_UNREADABLE',message:'native component refused',probed:1});
        expect(said.code).not.toBe('COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED');
      }
    const mac=communityControlFailureText('COMMUNITY_COMPONENT_STORE_UNREADABLE')!;
    expect(mac).toContain('이 Mac');expect(mac).not.toContain('이 기기');
    expect(mac).toContain('Control을 종료했다가 다시 연 뒤');expect(mac).toContain('다시 등록할 필요는 없습니다');
    expect(mac).not.toContain('「커뮤니티 기기 등록·승인」');
    const phone=communityFailureOnPhone(mac,{mac:'아젠투지 1호'},communityControlSentences());
    expect(phone).toStartWith('연결한 Mac(아젠투지 1호)의 AgentsToZ Control이 커뮤니티 등록 기록을 읽지 못했습니다.');
    expect(phone).toContain('그 Mac의 메뉴 막대에서 AgentsToZ Control을 종료했다가 다시 연 뒤');
    expect(phone).not.toContain('등록을 요청');
  });

  test('the real not-enrolled answers stay enrollment-required, and the screen is not read for them', async () => {
    for(const fields of [{configured:false,authority:null,binding:null},{configured:false,storeAvailable:false,authority:null,binding:null},{binding:null}])
      expect(await outcome(status(fields),true)).toMatchObject({reason:'enrollment-required',code:'COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED',probed:0});
    expect(await outcome(status({binding:{...binding,revision:0}}),true)).toMatchObject({reason:'enrollment-required',native:'registration:not-installed',code:'COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED',probed:0});
    // A readable store and a complete registration pass, with no screen read.
    expect(await outcome(status({}),true)).toEqual({reason:'none',probed:0});
  });
});

describe('the phone does not ask a shut gate twice', () => {
  test('settled sentences are the gates that wait for a person; the three that may pass on the next try are not', () => {
    const settled=new Set(communityControlSettledSentences());
    for(const code of ['COMMUNITY_COMPONENT_SCREEN_LOCKED','COMMUNITY_COMPONENT_SIGNATURE_REFUSED','COMMUNITY_COMPONENT_REFUSED',
      'COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED','COMMUNITY_COMPONENT_LOCAL_OFF','COMMUNITY_COMPONENT_NOT_AUTHORIZED'])
      expect(settled.has(communityControlFailureText(code)!),code).toBe(true);
    for(const purpose of ['agent','teams'] as const)
      expect(settled.has(communityControlFailureText('COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED',purpose)!)).toBe(true);
    for(const code of ['COMMUNITY_ACCESS_UNAVAILABLE','COMMUNITY_RELAY_UNREACHABLE','COMMUNITY_COMPONENT_DIRECTORY_UNAVAILABLE'])
      expect(settled.has(communityControlFailureText(code)!),code).toBe(false);
  });

  test('the portal skips its 1.5 s second ask for a settled refusal and keeps it for everything else', () => {
    const portal=readFileSync(new URL('../src/remote-control-portal-main.tsx',import.meta.url),'utf8');
    expect(portal).toContain('const MAC_COMMUNITY_SETTLED=new Set(communityControlSettledSentences());');
    expect(portal).toContain('if(retry&&!communityRefusalSettled(error)){setTimeout(');
    expect(portal).not.toContain('if(retry){setTimeout(');
  });

  test('the app server gives the community identity the screen-lock read', () => {
    const server=readFileSync(new URL('../api-server.ts',import.meta.url),'utf8');
    expect(server).toContain("import {createMacScreenLockProbe} from './src/macScreenLock';");
    expect(server).toMatch(/new NativeCommunityComponentIdentity\([^;]*createMacScreenLockProbe\(\)[,)]/);
  });
});
