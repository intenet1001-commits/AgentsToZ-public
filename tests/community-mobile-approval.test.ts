import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCommunityMobileAgent } from '../src/communityMobileAgent';
import { CommunityDeviceAuthorization, CommunityMobileUseSession } from '../src/communityMobilePrincipal';
import type { CommunityMobileEffectGuard, CommunityMobilePrincipal } from '../src/communityMobileControlTypes';
import { CrossDeviceApprovalHost, type CrossDeviceApprover } from '../src/crossDeviceApprovalHost';
import { CrossDeviceApprovalStore } from '../src/crossDeviceApprovalStore';
import { crossDeviceApprovalDecisionBytes, type CrossDeviceApprovalChallenge } from '../src/crossDeviceApprovalProtocol';
import type { OpsRequestHost } from '../src/opsRequestHost';
import { OpsRequestStore } from '../src/opsRequestStore';

const fixture = JSON.parse(readFileSync(new URL('../native/screen-control/Tests/Fixtures/community-mobile-control-v2.json', import.meta.url), 'utf8'));
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const hex = (n: number) => n.toString(16).padStart(64, '0');
/** A UUIDv7-shaped operation ID whose first 48 bits are its creation time, as the phone mints them. */
const operation = (at: number, n = 1) => { const t = at.toString(16).padStart(12, '0'); return `${t.slice(0, 8)}-${t.slice(8, 12)}-7000-8000-${n.toString(16).padStart(12, '0')}`; };

async function envelope(source: any, at: number, change: (body: any) => void = () => {}) {
  const value = JSON.parse(Buffer.from(source.payload, 'base64url').toString()), body = value[4];
  value[3] = at; body.issuedAt = at; body.expiresAt = at + 90_000;
  if (body.lastHumanAt !== undefined) { body.lastHumanAt = at; body.idleExpiresAt = at + 3600_000; }
  change(body);
  const point = Buffer.from(fixture.authority.issuerPublicKey, 'base64url'), d = Buffer.alloc(32); d[31] = fixture.softwareKeyScalars.issuer;
  const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url'), d: d.toString('base64url') }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const bytes = Buffer.from(JSON.stringify(value));
  return { payload: bytes.toString('base64url'), signature: Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.concat([Buffer.from('agentstoz.community-access.response/v2\0'), bytes]))).toString('base64url') };
}
/** The fixture phone, with its issuer-signed biometric key replaced by a key this test holds. */
async function principal(at: number, biometric: Uint8Array): Promise<CommunityMobilePrincipal> {
  const authority = fixture.authority, cid = fixture.mobileAuthorization.communityId;
  const mobile = await CommunityDeviceAuthorization.fromEnvelope(await envelope(fixture.envelopes.mobile, at, b => { b.biometricPublicKey = Buffer.from(biometric).toString('base64url'); }), authority, { deviceKind: 'mobile', communityId: cid, deviceId: fixture.mobileAuthorization.deviceId }, at);
  const receiver = await CommunityDeviceAuthorization.fromEnvelope(await envelope(fixture.envelopes.receiver, at), authority, { deviceKind: 'desktop', communityId: cid, deviceId: fixture.receiverAuthorization.deviceId }, at);
  const use = await CommunityMobileUseSession.fromEnvelope(await envelope(fixture.envelopes.use, at, b => { b.sessionId = fixture.useSession.sessionId; }), mobile, { sessionId: fixture.useSession.sessionId }, at);
  return { mobile, receiver, use };
}
async function key() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { raw, fingerprint: createHash('sha256').update(raw).digest('hex'),
    sign: async (bytes: Uint8Array) => Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new Uint8Array(bytes))).toString('base64url') };
}

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'atz-mobile-approval-'));
  roots.push(root);
  const hostKey = await key(), own = await key(), other = await key();
  const state = { now: fixture.now as number, nonce: 10, member: true };
  // This phone is enrolled with its own biometric key; another phone (another device) with another key.
  const enrolled: CrossDeviceApprover[] = [
    { fingerprint: own.fingerprint, publicKey: own.raw, grantRevision: 1, mobileDeviceId: fixture.mobileAuthorization.deviceId, mobileEnrollmentId: fixture.mobileAuthorization.enrollmentId },
    { fingerprint: other.fingerprint, publicKey: other.raw, grantRevision: 1, mobileDeviceId: id(77), mobileEnrollmentId: id(78) },
  ];
  const approvers = { list: enrolled };
  const host = new CrossDeviceApprovalHost(id(1), {
    store: new CrossDeviceApprovalStore(new OpsRequestStore(root, { read: async () => Buffer.alloc(32, 5), create: async () => Buffer.alloc(32, 5) }), () => state.now),
    executorDeviceId: fixture.receiverAuthorization.deviceId, approvers: async () => approvers.list, signChallenge: hostKey.sign,
    wallClock: () => state.now, nonce: () => hex(state.nonce++), bootId: id(3),
  });
  const p = await principal(state.now, own.raw);
  const unusedOps = {} as OpsRequestHost;
  const agent = (withApprovals = true) => createCommunityMobileAgent({ host: unusedOps, target: async () => null, now: () => state.now, ...(withApprovals ? { approvals: host } : {}) });
  const guard = (opId: string | null = operation(state.now)): CommunityMobileEffectGuard => ({
    operationId: opId, createdAt: opId ? Number.parseInt(opId.slice(0, 8) + opId.slice(9, 13), 16) : null,
    active: () => state.member, beforeEffect: async () => { if (!state.member) throw Error('revoked'); },
  });
  const ask = (n: number) => host.request({ approvalId: id(300 + n), taskId: id(400 + n), originDeviceId: id(500), rootKind: 'human', kind: 'start', action: 'start',
    projectLabel: 'ShadowLoop', summary: '내보내기 화면 만들기', factsDigest: hex(600 + n) });
  const inbox = async (pp = p) => (await (await agent().prepare(pp, 'mobile-agent', 'query', { kind: 'agent', op: 'approvals' })).run(guard(null))) as Awaited<ReturnType<CrossDeviceApprovalHost['inbox']>>;
  const decision = async (signer: { sign(b: Uint8Array): Promise<string> }, c: CrossDeviceApprovalChallenge, value: 'approve' | 'deny' = 'approve') =>
    ({ approvalId: c.approvalId, nonce: c.nonce, decision: value, signature: await signer.sign(crossDeviceApprovalDecisionBytes(c, value)) });
  return { state, host, own, other, p, agent, guard, ask, inbox, decision, approvers };
}

test('the three ops are listed only where the approval core runs; older Macs refuse them and older phones never need them', async () => {
  const f = await setup();
  const ops = (withApprovals: boolean) => f.agent(withApprovals).capabilities('mobile-agent').map(c => `${c.mode}:${c.op}`);
  expect(ops(false)).toEqual(['query:targets', 'effect:submit', 'query:status', 'query:read']);
  expect(ops(true)).toEqual(['query:targets', 'effect:submit', 'query:status', 'query:read', 'query:approvals', 'effect:decide', 'effect:stop']);
  expect(f.agent(true).capabilities('mobile-teams')).toEqual([]);
  await expect(f.agent(false).prepare(f.p, 'mobile-agent', 'query', { kind: 'agent', op: 'approvals' })).rejects.toThrow('MOBILE_AGENT_COMMAND_UNAVAILABLE');
  // Strict shape and mode: a decision is an effect, the inbox a query; no extra keys.
  await expect(f.agent().prepare(f.p, 'mobile-agent', 'effect', { kind: 'agent', op: 'approvals' })).rejects.toThrow();
  await expect(f.agent().prepare(f.p, 'mobile-agent', 'query', { kind: 'agent', op: 'decide', decision: {} })).rejects.toThrow();
  await expect(f.agent().prepare(f.p, 'mobile-agent', 'query', { kind: 'agent', op: 'approvals', all: true })).rejects.toThrow();
  await expect(f.agent().prepare(f.p, 'mobile-agent', 'effect', { kind: 'agent', op: 'stop', taskId: 'x' })).rejects.toThrow();
});

test('the enrolled phone lists, signs and decides; the result survives as the operation receipt', async () => {
  const f = await setup();
  await f.ask(1);
  const listed = await f.inbox();
  expect(listed.registered).toBe(true);
  const card = listed.approvals[0]!;
  if (card.card !== 'approve') throw Error('expected approve card');
  expect(card.challenge.executorDeviceId).toBe(fixture.receiverAuthorization.deviceId);
  const opId = operation(f.state.now, 2);
  const prepared = await f.agent().prepare(f.p, 'mobile-agent', 'effect', { kind: 'agent', op: 'decide', decision: await f.decision(f.own, card.challenge) });
  expect(await prepared.run(f.guard(opId))).toMatchObject({ approvalId: id(301), state: 'approved', outcome: 'decided' });
  expect(await f.agent().authorizeReceipt(f.p, 'mobile-agent', prepared.scope)).toBe(true);
  expect(await f.agent().readReceipt!(f.p, 'mobile-agent', prepared.scope, opId, f.guard(opId).createdAt!)).toEqual({ state: 'result', result: { approvalId: id(301), state: 'approved', outcome: 'already', taskStopped: false } });
  expect(await f.agent(false).authorizeReceipt(f.p, 'mobile-agent', prepared.scope)).toBe(false);
  expect(await f.host.consume(id(301), hex(601))).toMatchObject({ outcome: 'consumed' });
});

test('an operation older than thirty seconds, or without its own operation ID, decides nothing', async () => {
  const f = await setup();
  await f.ask(1);
  const card = (await f.inbox()).approvals[0]!;
  if (card.card !== 'approve') throw Error('expected approve card');
  const prepared = await f.agent().prepare(f.p, 'mobile-agent', 'effect', { kind: 'agent', op: 'decide', decision: await f.decision(f.own, card.challenge) });
  await expect(prepared.run(f.guard(operation(f.state.now - 30_001)))).rejects.toThrow('MOBILE_AGENT_OPERATION_EXPIRED');
  await expect(prepared.run(f.guard(null))).rejects.toThrow('MOBILE_AGENT_OPERATION_EXPIRED');
  await expect(prepared.run(f.guard(operation(f.state.now + 60_000)))).rejects.toThrow('MOBILE_AGENT_OPERATION_EXPIRED');
  expect(await f.host.status(id(301))).toMatchObject({ state: 'pending' });
  expect(await prepared.run(f.guard(operation(f.state.now - 29_000)))).toMatchObject({ state: 'approved' });
});

test('a key not enrolled at this Mac, or a signer other than the phone that asks, is refused', async () => {
  const f = await setup();
  await f.ask(1);
  // The other phone's challenge exists, but this phone may neither see nor decide it, even with that phone's valid signature.
  const otherNonce = hex(11), own = (await f.inbox()).approvals[0]!;
  if (own.card !== 'approve') throw Error('expected approve card');
  expect(own.nonce).not.toBe(otherNonce);
  const otherChallenge = { ...own.challenge, nonce: otherNonce, approverKeyFingerprint: f.other.fingerprint };
  const forged = await f.agent().prepare(f.p, 'mobile-agent', 'effect', { kind: 'agent', op: 'decide', decision: await f.decision(f.other, otherChallenge) });
  await expect(forged.run(f.guard())).rejects.toThrow('APPROVAL_APPROVER_NOT_REGISTERED');
  // This phone's own row signed by the other phone's key.
  const swapped = await f.agent().prepare(f.p, 'mobile-agent', 'effect', { kind: 'agent', op: 'decide', decision: await f.decision(f.other, own.challenge) });
  await expect(swapped.run(f.guard())).rejects.toThrow('APPROVAL_SIGNATURE_INVALID');
  // A phone whose issuer-signed biometric key is not the enrolled one sees no inbox and decides nothing.
  const stranger = await key(), strangerPhone = await principal(f.state.now, stranger.raw);
  expect(await f.inbox(strangerPhone)).toEqual({ registered: false, approvals: [] });
  const denied = await f.agent().prepare(strangerPhone, 'mobile-agent', 'effect', { kind: 'agent', op: 'decide', decision: await f.decision(stranger, own.challenge) });
  await expect(denied.run(f.guard())).rejects.toThrow('APPROVAL_APPROVER_NOT_REGISTERED');
  // Enrollment withdrawn at the Mac: nothing listed, nothing decided.
  f.approvers.list = [];
  expect(await f.inbox()).toEqual({ registered: false, approvals: [] });
  const late = await f.agent().prepare(f.p, 'mobile-agent', 'effect', { kind: 'agent', op: 'decide', decision: await f.decision(f.own, own.challenge) });
  await expect(late.run(f.guard())).rejects.toThrow('APPROVAL_APPROVER_NOT_REGISTERED');
  expect(await f.host.status(id(301))).toMatchObject({ state: 'pending' });
});

test('「작업 멈추기」 stops only a task this phone can see, and a withdrawn member cannot use the channel', async () => {
  const f = await setup();
  await f.ask(1);
  const stop = async (taskId: string, n: number) => (await f.agent().prepare(f.p, 'mobile-agent', 'effect', { kind: 'agent', op: 'stop', taskId })).run(f.guard(operation(f.state.now, n)));
  await expect(stop(id(999), 3)).rejects.toThrow('APPROVAL_TASK_NOT_FOUND');
  expect(await stop(id(401), 4)).toEqual({ taskId: id(401), stopped: true, fresh: true });
  expect(await f.host.taskStopped(id(401))).toBe(true);
  expect(await f.host.status(id(301))).toMatchObject({ state: 'cancelled' });
  const scope = (await f.agent().prepare(f.p, 'mobile-agent', 'effect', { kind: 'agent', op: 'stop', taskId: id(401) })).scope;
  expect(await f.agent().readReceipt!(f.p, 'mobile-agent', scope, operation(f.state.now, 4), f.state.now)).toEqual({ state: 'result', result: { taskId: id(401), stopped: true } });
  f.state.member = false;
  await expect((await f.agent().prepare(f.p, 'mobile-agent', 'query', { kind: 'agent', op: 'approvals' })).run(f.guard(null))).rejects.toThrow();
});
