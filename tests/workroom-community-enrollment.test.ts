import {test, expect} from 'bun:test';
import {normalizeMobileWorkspaceRequest,normalizeMobileWorkspaceResult} from '../src/mobileWorkspaceProtocol';
import {communityEnrollmentClient, type EnrollmentConnection, type EnrollmentOperation} from '../src/workroomCommunityEnrollment';

const id = (n: number) => 'a0000000-0000-4000-8000-' + String(n).padStart(12,'0');
const trust = {kind:'workspace',action:'community.enrollmentTrust',screenFingerprint:'1'.repeat(64),profileId:id(3),anchorDigest:'a'.repeat(64)};
const approval = {kind:'workspace',action:'community.enrollmentBind',bound:true};
const proof = {inviteBinding:'e'.repeat(64),recordHash:'b'.repeat(64),
  devicePublicKey:Buffer.from([4,...Array(64).fill(13)]).toString('base64url'),deviceSignature:Buffer.alloc(64,7).toString('base64url')};

function fixture() {
  let member: string | null = id(1);
  let route: EnrollmentConnection | null;
  const sent: EnrollmentOperation[] = [];
  const state = {reply:(op: EnrollmentOperation): unknown => op.action === 'community.enrollmentTrust' ? trust : approval};
  const initial = {receiver:{},host:id(4),controller:id(5),target:'granted-project',
    async send(op: EnrollmentOperation) {
      const packet=normalizeMobileWorkspaceRequest({operation:'workspace',requestId:id(9),targetId:'granted-project',workspace:op});
      sent.push(packet.workspace as EnrollmentOperation);
      const reply=state.reply(op);
      try { return normalizeMobileWorkspaceResult(reply); } catch { return null; }
    }};
  route = initial;
  return {client:communityEnrollmentClient(() => route, async () => member), initial, sent,state,
    member:(next: string | null) => {member = next;}, route:(next: EnrollmentConnection | null) => {route = next;}};
}

test('the same authenticated route and exact verified subject bind one attested transaction', async () => {
  const f=fixture(), scope=await f.client.read();
  expect(scope).toEqual({subject:id(1),host:id(4),controller:id(5),profileId:id(3),screenFingerprint:'1'.repeat(64),anchorDigest:'a'.repeat(64)});
  expect(await f.client.bind(scope,proof)).toBe(true);
  expect(f.sent).toEqual([{action:'community.enrollmentTrust'},{action:'community.enrollmentBind',enrollment:proof}]);
});

test('offline membership, incomplete replies and an account switch after the read give no scope', async () => {
  const f=fixture(); f.member(null); expect(await f.client.read()).toBeNull(); expect(f.sent).toEqual([]);
  f.member(id(1)); f.state.reply=() => ({...trust, profileId:'bad'}); expect(await f.client.read()).toBeNull();
  f.state.reply=() => ({...trust,extra:'unrecognized'}); expect(await f.client.read()).toBeNull();
  f.state.reply=() => {f.member(id(2));return trust;}; expect(await f.client.read()).toBeNull();
});

test('cancelled or different memberships, target, Mac, connection and device records cannot be bound', async () => {
  for(const changed of ['subject','host','controller','target','receiver','none','proof','unexpectedField','anchorDigest']) {
    const f=fixture(); const scope=await f.client.read();
    if(changed==='subject') f.member(id(8));
    else if(changed==='none') f.route(null);
    else if(changed==='host'||changed==='controller'||changed==='target') f.route({...f.initial,[changed]:id(9)});
    else if(changed==='receiver') f.route({...f.initial,receiver:{}});
    expect(await f.client.bind(changed==='anchorDigest'?{...scope,anchorDigest:'0'.repeat(64)}:scope,
      changed==='proof'?{...proof,deviceSignature:'invalid'}:changed==='unexpectedField'?{...proof,extra:'x'}:proof)).toBe(false);
    expect(f.sent.map(s=>s.action)).toEqual(['community.enrollmentTrust']);
  }
});

test('a rejected Mac, unrelated result or account change during binding cannot unlock adoption', async () => {
  for(const reply of [{...approval,bound:false},{...approval,extra:1},trust,'changed-user']) {
    const f=fixture(); const scope=await f.client.read();
    f.state.reply=() => {if(reply==='changed-user'){f.member(id(2));return approval;}return reply;};
    expect(await f.client.bind(scope,proof)).toBe(false);
  }
});
