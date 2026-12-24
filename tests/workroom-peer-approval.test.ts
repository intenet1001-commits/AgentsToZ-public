import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import golden from './fixtures/workroom-peer-approval-v1.json';
import { verifyScreenWorkroomSignature } from '../src/screenWorkroomDirectProtocol';
import { WorkroomPeerApprovalHost } from '../src/workroomPeerApprovalHost';
import {
  parseWorkroomPeerApprovalChallenge, workroomPeerApprovalBytes, workroomPeerChallengeBytes,
  WORKROOM_PEER_APPROVAL_TTL_MS, type WorkroomPeerApprovalBinding,
} from '../src/workroomPeerApprovalProtocol';

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const hex = (value: number) => value.toString(16).padStart(64, '0');

async function createKey() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return {
    raw, fingerprint: createHash('sha256').update(raw).digest('hex'),
    sign: async (bytes: Uint8Array) => Buffer.from(await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new Uint8Array(bytes),
    )).toString('base64url'),
  };
}

async function setup() {
  const hostKey = await createKey();
  const approver = await createKey();
  const binding: WorkroomPeerApprovalBinding = {
    controllerSessionId: id(1), requesterDeviceId: hex(2), requesterKeyFingerprint: hex(3),
    workroomSessionId: id(4), approverKeyFingerprint: approver.fingerprint, grantRevision: 8,
  };
  let elapsed = 0;
  let wall = 1_800_000_000_000;
  let nextNonce = 10;
  let valid = true;
  let beforeBind: (() => void) | undefined;
  const options = {
    bootId: id(7), wallClock: () => wall, monotonicClock: () => elapsed, nonce: () => hex(nextNonce++),
    binding: (input: WorkroomPeerApprovalBinding) => {
      beforeBind?.();
      const same = Object.entries(binding).every(([key, value]) => input[key as keyof WorkroomPeerApprovalBinding] === value);
      return valid && same ? { approverPublicKey: approver.raw, workroomLabel: '배포 검토 워크룸' } : null;
    },
    signChallenge: hostKey.sign,
  };
  const host = new WorkroomPeerApprovalHost(id(6), options);
  return {
    host, hostKey, approver, binding, options, begin: async () => (await host.begin(binding, id(5)))!,
    revoke: () => { valid = false; },
    move: (time: number) => { elapsed += time; },
    resetWall: () => { wall = 1; },
    onLookup: (f: () => void) => { beforeBind = f; },
  };
}

test('shared wire bytes match the native verifier vector', () => {
  const challenge = parseWorkroomPeerApprovalChallenge(golden.challenge)!;
  expect(Buffer.from(workroomPeerChallengeBytes(challenge)).toString('hex')).toBe(golden.challengeHex);
  expect(Buffer.from(workroomPeerApprovalBytes(challenge)).toString('hex')).toBe(golden.approvalHex);
  expect(parseWorkroomPeerApprovalChallenge({ ...challenge, extra: 'x' })).toBeNull();
  expect(parseWorkroomPeerApprovalChallenge({ ...challenge, expiresAt: challenge.expiresAt + 1 })).toBeNull();
  expect(parseWorkroomPeerApprovalChallenge({ ...challenge, workroomLabel: '조용\u202e한 변경' })).toBeNull();
  expect(parseWorkroomPeerApprovalChallenge({ ...challenge, workroomLabel: 'Cafe\u0301' })).toBeNull();
});

test('a retry returns the same challenge and only the selected approver can list it', async () => {
  const h = await setup();
  const [first, retry] = await Promise.all([h.begin(), h.begin()]);
  expect(retry).toEqual(first);
  expect(await verifyScreenWorkroomSignature(h.hostKey.raw, workroomPeerChallengeBytes(first.challenge), first.signature)).toBe(true);
  expect(await h.host.begin(h.binding, id(9))).toBeNull();
  expect(await h.host.pending(hex(0))).toEqual([]);
  expect(await h.host.pending(h.approver.fingerprint)).toEqual([first]);
  expect(h.host.status({ ...h.binding, requesterDeviceId: hex(100) }, first.challenge.nonce)).toBeNull();
});

test('a host signature, a different approver, and different session bytes cannot approve', async () => {
  const h = await setup(), signed = await h.begin(), challenge = signed.challenge;
  const other = await createKey();
  const payload = workroomPeerApprovalBytes(challenge);
  expect(await h.host.approve(h.binding.approverKeyFingerprint, challenge.nonce, signed.signature)).toBeNull();
  expect(await h.host.approve(other.fingerprint, challenge.nonce, await h.approver.sign(payload))).toBeNull();
  expect(await h.host.approve(h.approver.fingerprint, challenge.nonce, await other.sign(payload))).toBeNull();
  const fields = ['hostId', 'hostBootId', 'controllerSessionId', 'workroomSessionId', 'requestId'] as const;
  for (const field of fields) {
    const altered = { ...challenge, [field]: id(100) };
    expect(await h.host.approve(h.approver.fingerprint, challenge.nonce, await h.approver.sign(workroomPeerApprovalBytes(altered)))).toBeNull();
  }
});

test('concurrent approvals and retries still permit a single consume for the original requester', async () => {
  const h = await setup(), { challenge } = await h.begin();
  const signature = await h.approver.sign(workroomPeerApprovalBytes(challenge));
  const approve = () => h.host.approve(h.approver.fingerprint, challenge.nonce, signature);
  const [a, b] = await Promise.all([approve(), approve()]);
  expect(a?.state).toBe('approved');
  expect(b).toEqual(a);
  expect(await h.host.pending(h.approver.fingerprint)).toEqual([]);
  expect(h.host.consume({ ...h.binding, workroomSessionId: id(8) }, challenge.nonce)).toBeNull();
  expect(h.host.consume({ ...h.binding, requesterKeyFingerprint: hex(12) }, challenge.nonce)).toBeNull();
  expect(h.host.consume({ ...h.binding, grantRevision: h.binding.grantRevision + 1 }, challenge.nonce)).toBeNull();
  expect(new WorkroomPeerApprovalHost(id(6), { ...h.options, bootId: id(99) }).consume(h.binding, challenge.nonce)).toBeNull();
  expect(h.host.consume(h.binding, challenge.nonce)?.state).toBe('consumed');
  expect(h.host.consume(h.binding, challenge.nonce)).toBeNull();
  expect((await approve())?.state).toBe('consumed');
});

test('approval rechecks the active grant after signature verification and again at use', async () => {
  const first = await setup(), { challenge } = await first.begin();
  const proof = await first.approver.sign(workroomPeerApprovalBytes(challenge));
  first.onLookup(() => queueMicrotask(first.revoke));
  expect(await first.host.approve(first.approver.fingerprint, challenge.nonce, proof)).toBeNull();
  expect(first.host.status(first.binding, challenge.nonce)?.state).toBe('revoked');

  const second = await setup(), issued = await second.begin();
  const signature = await second.approver.sign(workroomPeerApprovalBytes(issued.challenge));
  expect((await second.host.approve(second.approver.fingerprint, issued.challenge.nonce, signature))?.state).toBe('approved');
  second.revoke();
  expect(second.host.consume(second.binding, issued.challenge.nonce)).toBeNull();
  expect(second.host.status(second.binding, issued.challenge.nonce)?.state).toBe('revoked');
});

test('one request can be approved on either eligible device and spent only once', async () => {
  const h = await setup();
  const other = await createKey();
  const second = { ...h.binding, approverKeyFingerprint: other.fingerprint, grantRevision: 9 };
  const host = new WorkroomPeerApprovalHost(id(6), { ...h.options,
    binding: binding => binding.approverKeyFingerprint === other.fingerprint
      ? { approverPublicKey: other.raw, workroomLabel: '배포 검토 워크룸' }
      : h.options.binding(binding),
  });
  const request = await host.beginMany([h.binding, second], id(5));
  expect(request).not.toBeNull();
  const nonce = request!.challenge.nonce;
  expect(await host.beginMany([second, h.binding], id(5))).toEqual(request);
  expect(await host.begin(h.binding, id(5))).toBeNull();
  expect(await host.beginMany([h.binding, { ...second, workroomSessionId: id(8) }], id(9))).toBeNull();
  const [otherRequest] = await host.pending(other.fingerprint);
  expect(otherRequest?.challenge.requestId).toBe(request?.challenge.requestId);
  expect(otherRequest?.challenge.nonce).not.toBe(nonce);
  const proof = await other.sign(workroomPeerApprovalBytes(otherRequest!.challenge));
  const firstProof = await h.approver.sign(workroomPeerApprovalBytes(request!.challenge));
  expect(await host.approve(other.fingerprint, nonce, proof)).toBeNull();
  h.revoke();
  expect(host.status(h.binding, nonce)?.state).toBe('pending');
  expect(await host.approve(h.approver.fingerprint, nonce, firstProof)).toBeNull();
  expect(await host.approve(other.fingerprint, otherRequest!.challenge.nonce, proof)).toMatchObject({ state: 'approved' });
  expect(host.approvedForRoom(h.binding, id(8), nonce)).toEqual([]);
  expect(host.approvedForRoom(h.binding, h.binding.workroomSessionId, nonce)).toEqual([second]);
  expect(host.consume(second, nonce)).toMatchObject({ nonce, state: 'consumed' });
  expect(host.status(h.binding, nonce)?.state).toBe('consumed');
  expect(host.consume(second, otherRequest!.challenge.nonce)).toBeNull();
  expect(host.consume(h.binding, nonce)).toBeNull();
});

test('local wall-clock changes cannot extend expiry, and the requester can cancel independently', async () => {
  const h = await setup(), { challenge } = await h.begin();
  const signature = await h.approver.sign(workroomPeerApprovalBytes(challenge));
  h.resetWall();
  h.move(WORKROOM_PEER_APPROVAL_TTL_MS);
  expect(await h.host.approve(h.approver.fingerprint, challenge.nonce, signature)).toBeNull();
  expect(h.host.status(h.binding, challenge.nonce)?.state).toBe('expired');

  const other = await setup(), issued = await other.begin();
  expect(other.host.cancel({ ...other.binding, requesterDeviceId: hex(8) }, issued.challenge.nonce)).toBeNull();
  expect(other.host.cancel(other.binding, issued.challenge.nonce)?.state).toBe('cancelled');
  expect(await other.host.pending(other.approver.fingerprint)).toEqual([]);
});

test('one requester cannot fill every open approval slot and block other devices', async () => {
  const hostKey = await createKey(), approver = await createKey();
  let nextNonce = 100;
  const host = new WorkroomPeerApprovalHost(id(6), {
    bootId: id(7), wallClock: () => 1_800_000_000_000, monotonicClock: () => 0, nonce: () => hex(nextNonce++),
    binding: () => ({ approverPublicKey: approver.raw, workroomLabel: '배포 검토 워크룸' }), signChallenge: hostKey.sign,
  });
  const binding = (requester: number, room: number): WorkroomPeerApprovalBinding => ({
    controllerSessionId: id(requester), requesterDeviceId: hex(requester), requesterKeyFingerprint: hex(requester + 50),
    workroomSessionId: id(200 + room), approverKeyFingerprint: approver.fingerprint, grantRevision: 8,
  });
  expect(await host.begin(binding(1, 1), id(301))).not.toBeNull();
  expect(await host.begin(binding(1, 2), id(302))).not.toBeNull();
  // A third Workroom from the same iPhone is refused; its earlier requests are still readable.
  expect(await host.begin(binding(1, 3), id(303))).toBeNull();
  expect(await host.begin(binding(1, 1), id(301))).not.toBeNull();
  // Another device still gets a slot.
  expect(await host.begin(binding(2, 4), id(304))).not.toBeNull();
});

// Review 2026-12-17: the wake-up after an approval reached only a waiter holding the group's first nonce, while the Screen
// listener holds the nonce `signedGroup` returned (the first that signed). Every nonce of the group is told now.
test('an approval on any device of a group wakes a waiter holding any nonce of that group', async () => {
  const h = await setup();
  const other = await createKey();
  const second = { ...h.binding, approverKeyFingerprint: other.fingerprint, grantRevision: 9 };
  const host = new WorkroomPeerApprovalHost(id(6), { ...h.options,
    binding: binding => binding.approverKeyFingerprint === other.fingerprint
      ? { approverPublicKey: other.raw, workroomLabel: '배포 검토 워크룸' }
      : h.options.binding(binding),
  });
  const request = await host.beginMany([h.binding, second], id(5));
  const [otherRequest] = await host.pending(other.fingerprint);
  const woken: string[] = [];
  host.onApproved(nonce => woken.push(nonce));
  const proof = await other.sign(workroomPeerApprovalBytes(otherRequest!.challenge));
  expect(await host.approve(other.fingerprint, otherRequest!.challenge.nonce, proof)).toMatchObject({ state: 'approved' });
  expect(woken).toContain(request!.challenge.nonce);
  expect(woken).toContain(otherRequest!.challenge.nonce);
});
