import {expect, test} from 'bun:test';
import {createCommunityEnrollmentChannel} from '../src/communityEnrollmentChannel';
import {COMMUNITY_ENROLLMENT_TRUST_ACTION as read, COMMUNITY_ENROLLMENT_BIND_ACTION as bind, isCommunityEnrollmentBinding,
  readCommunityEnrollmentTrust, type CommunityEnrollmentTrust} from '../src/communityEnrollmentTrust';
import {createMobileWorkspaceGateway} from '../src/mobileWorkspaceGateway';
import {normalizeMobileWorkspaceRequest,normalizeMobileWorkspaceResult,type MobileWorkspaceRequest} from '../src/mobileWorkspaceProtocol';
import type {CommunityAnchorStatusAnswer} from '../src/communityTrustAnchorStatus';

const trust = {screenFingerprint:'a'.repeat(64),profileId:'66bc075d-9170-42fb-a476-9302fa270474',anchorDigest:'b'.repeat(64)};
const binding = {inviteBinding:'c'.repeat(64),recordHash:'d'.repeat(64),devicePublicKey:Buffer.concat([Buffer.from([4]), Buffer.alloc(64,3)]).toString('base64url'),deviceSignature:Buffer.alloc(64,5).toString('base64url')};
function ask(action: typeof read | typeof bind, targetId='control_1234'): MobileWorkspaceRequest {
  return {operation:'workspace',targetId,requestId:'request_12345',workspace:action===read?{action}:{action,enrollment:{...binding}}};
}

test('QR values, guessed account IDs and data-project arguments cannot replace the host-selected trust scope',()=>{
  for(const key of ['user','target','profileId','anchorDigest','enrollment']) expect(()=>normalizeMobileWorkspaceRequest({...ask(read),workspace:{action:read,[key]:trust.profileId}})).toThrow();
  expect(normalizeMobileWorkspaceRequest(ask(bind))).toEqual(ask(bind));
  for(const invalid of [{deviceSignature:binding.deviceSignature+'='},{devicePublicKey:Buffer.alloc(65,1).toString('base64url')},{recordHash:'A'.repeat(64)},{extra:true}]){
    expect(isCommunityEnrollmentBinding({...binding,...invalid})).toBeFalse();
    expect(()=>normalizeMobileWorkspaceRequest({...ask(bind),workspace:{action:bind,enrollment:{...binding,...invalid}}})).toThrow();
  }
  expect(normalizeMobileWorkspaceResult({kind:'workspace',action:read,...trust})).toEqual({kind:'workspace',action:read,...trust});
  expect(normalizeMobileWorkspaceResult({kind:'workspace',action:bind,bound:true})).toEqual({kind:'workspace',action:bind,bound:true});
  for(const invalid of [{kind:'workspace',action:read,...trust,bound:true},{kind:'workspace',action:bind,bound:false},{kind:'workspace',action:'push.identity',screenFingerprint:trust.screenFingerprint,profileId:trust.profileId}])
    expect(()=>normalizeMobileWorkspaceResult(invalid)).toThrow();
});

test('sealed, provisional, rotated or unpinned registrations return no independent coordinates',async()=>{
  function state(overrides:object={}):CommunityAnchorStatusAnswer {
    return {supported:true,status:{mode:'runtime',state:'active',pinned:true,adoption:1,
      anchor:{origin:'https://fixture.workers.dev',profileId:trust.profileId,issuerPublicKey:binding.devicePublicKey},
      digest:trust.anchorDigest,fingerprint:null,generation:2,proposal:null,proposalsLeft:0,...overrides}};
  }
  for(const overrides of [{mode:'sealed'},{state:'provisional'},{pinned:false},{adoption:0}]){
    expect(await readCommunityEnrollmentTrust(async()=>state(overrides),async()=>trust.screenFingerprint)).toBeNull();
  }
  let n=0;
  expect(await readCommunityEnrollmentTrust(async()=>state({adoption:++n}),async()=>trust.screenFingerprint)).toBeNull();
  expect(await readCommunityEnrollmentTrust(async()=>state(),async()=>trust.screenFingerprint)).toEqual({...trust,adoption:1});
});

test('the same live authenticated Workroom binds the device once and Main checks the actual grant again',async()=>{
  let active=true,project='https://qa.supabase.co',now=0,actual={...trust,adoption:1};
  const calls:Record<string,unknown>[]=[];
  const channel=createCommunityEnrollmentChannel({verifiedMain:true,request:async v=>{calls.push(v);return {success:true};}},
    async()=>actual,p=>p===project,()=>now);
  const scope={owner:'internet:session',device:'device:host:controller',target:'p1',revision:1,relayProject:project,active:()=>active};
  const verify=()=>channel.verifies({channel:calls[0]?.channel,inviteBinding:binding.inviteBinding,recordHash:binding.recordHash,devicePublicKey:binding.devicePublicKey});
  await expect(channel.request(scope,binding)).rejects.toThrow();
  await channel.request(scope);
  expect(await verify()).toBeFalse();
  const ready=()=>channel.verifies({phase:'ready',channel:calls[0]?.channel,...trust});
  expect(await ready()).toBeTrue();
  actual={...trust,adoption:2};expect(await ready()).toBeFalse();actual={...trust,adoption:1};
  await channel.request(scope,binding);
  expect(calls[0]?.channel).toBe(calls[1]?.channel);
  expect(await verify()).toBeTrue();
  const beforeFinalRefresh=calls.length;
  await channel.request(scope);
  expect(calls.length).toBe(beforeFinalRefresh);
  expect(await verify()).toBeTrue();
  expect(await channel.verifies({channel:calls[0]?.channel,...binding})).toBeFalse();
  expect(await channel.verifies({channel:calls[0]?.channel,inviteBinding:'0'.repeat(64),recordHash:binding.recordHash,devicePublicKey:binding.devicePublicKey})).toBeFalse();
  actual={...trust,adoption:1,profileId:'73b8af44-f9e1-4adc-aaa7-d5cf0ecf79e5'};
  expect(await verify()).toBeFalse();
  actual={...trust,adoption:1};active=false;expect(await verify()).toBeFalse();
  active=true;project='https://other.supabase.co';expect(await verify()).toBeFalse();
  project=scope.relayProject;now=120_000;expect(await verify()).toBeFalse();
  await expect(channel.request(scope,binding)).rejects.toThrow();
});

test('LAN, Screen, forwarded requests, missing direct project and revoked grants cannot enter the native link',async()=>{
  let granted=true, live=true, calls=0, invalidated=false;
  const gateway=createMobileWorkspaceGateway({terminal:async()=>({sessions:[]}),active:()=>live,
    resolve:async()=>[{controlId:'control_1234',runtimeTargetId:'project1'}],
    consent:async()=>({targetIds:new Set(granted?['project1']:['other']),workspaceScopes:[],requestOwner:'device',revision:1,isActive:()=>live}),
    perform:async()=>{throw Error('unrelated');},
    communityEnrollmentTrust:async():Promise<CommunityEnrollmentTrust>=>{calls++;if(invalidated)live=false;return trust;}});
  for(const owner of ['lan:one','screen:one','guest'])await expect(gateway(ask(read),[],owner,()=>true,undefined,undefined,'https://qa.supabase.co')).rejects.toThrow();
  await expect(gateway(ask(read),[],'internet:one',()=>true,'other',undefined,'https://qa.supabase.co')).rejects.toThrow();
  await expect(gateway(ask(read),[],'internet:one')).rejects.toThrow();
  granted=false;await expect(gateway(ask(read),[],'internet:one',()=>true,undefined,undefined,'https://qa.supabase.co')).rejects.toThrow();
  expect(calls).toBe(0);
  granted=true;expect(await gateway(ask(read),[],'internet:one',()=>true,undefined,undefined,'https://qa.supabase.co')).toEqual({kind:'workspace',action:read,...trust});
  expect(await gateway(ask(bind),[],'internet:one',()=>true,undefined,undefined,'https://qa.supabase.co')).toEqual({kind:'workspace',action:bind,bound:true});
  invalidated=true;await expect(gateway(ask(read),[],'internet:one',()=>true,undefined,undefined,'https://qa.supabase.co')).rejects.toThrow();
});
