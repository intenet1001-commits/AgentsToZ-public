import {test,expect} from 'bun:test';
import {createComputerUseCommunityRegistrationReader,readComputerUseCommunityRegistration} from '../src/computerUseCommunityRegistration';
import {CommunityComponentError} from '../src/communityComponentIdentity';

const peer=(agentDeviceId:string)=>({body:{agentDeviceId}});
const identity=(over:Partial<{auth:()=>Promise<any>;dir:()=>Promise<any>}>={})=>({
  currentAuthorization:over.auth??(async()=>peer('self')),
  directory:over.dir??(async()=>[peer('self'),peer('a'),peer('b'),peer('a')]),
});

test('a registered Mac counts the other registered Macs once each, never itself',async()=>{
  expect(await readComputerUseCommunityRegistration(identity())).toEqual({state:'ready',otherMacs:2});
  expect(await readComputerUseCommunityRegistration(identity({dir:async()=>[peer('self')]}))).toEqual({state:'ready',otherMacs:0});
});

test('a refusal is named by the same code and sentence a remote call would use',async()=>{
  const off=await readComputerUseCommunityRegistration(identity({auth:async()=>{throw new CommunityComponentError('local-off','x');}}));
  expect(off).toMatchObject({state:'refused',code:'COMMUNITY_COMPONENT_LOCAL_OFF'});
  expect((off as any).message).toContain('커뮤니티 연결이 꺼졌습니다');
  const notEnrolled=await readComputerUseCommunityRegistration(identity({auth:async()=>{throw new CommunityComponentError('enrollment-required','x');}}));
  expect(notEnrolled).toMatchObject({state:'refused',code:'COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED'});
  expect((notEnrolled as any).message).toContain('「커뮤니티 기기 등록·승인」');
  // Phase 1 C7: a runtime build whose Control has no confirmed anchor keeps the code and says how to connect.
  const notConnected=await readComputerUseCommunityRegistration(identity({auth:async()=>{throw new CommunityComponentError('not-connected','x','registration:not-configured');}}));
  expect(notConnected).toEqual({state:'refused',code:'COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED',message:'이 Mac은 아직 내 커뮤니티에 연결되지 않았습니다. 헬프데스크 →「내 커뮤니티 만들기·연결」을 한 번 하면 켜집니다.'});
  // The directory not answering proves nothing either way.
  const directory=await readComputerUseCommunityRegistration(identity({dir:async()=>{throw new Error('down');}}));
  expect(directory).toMatchObject({state:'unreachable',code:'COMMUNITY_COMPONENT_DIRECTORY_UNAVAILABLE'});
  const network=await readComputerUseCommunityRegistration(identity({dir:async()=>{throw new TypeError('fetch failed');}}));
  expect(network.state).toBe('unreachable');
});

test('the reader caches, shares one read, answers unknown when slow and without an identity',async()=>{
  let clock=1000,reads=0;
  const reader=createComputerUseCommunityRegistrationReader(identity({dir:async()=>{reads++;return [peer('self'),peer('a')];}}),{now:()=>clock,ttlMs:30_000});
  const [a,b]=await Promise.all([reader(),reader()]);
  expect(a).toEqual({state:'ready',otherMacs:1});expect(b).toEqual(a);expect(reads).toBe(1);
  clock+=29_000;await reader();expect(reads).toBe(1);
  clock+=2_000;await reader();expect(reads).toBe(2);
  expect(await createComputerUseCommunityRegistrationReader(undefined)()).toEqual({state:'unknown'});
  let release:()=>void=()=>{};
  const slow=createComputerUseCommunityRegistrationReader(identity({dir:()=>new Promise(resolve=>{release=()=>resolve([peer('self')]);})}),{timeoutMs:20});
  expect(await slow()).toEqual({state:'unknown'});
  release();await new Promise(resolve=>setTimeout(resolve,0));
  expect(await slow()).toEqual({state:'ready',otherMacs:0});
});
