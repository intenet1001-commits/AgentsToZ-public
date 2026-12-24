import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CrossDeviceApprovalHost, CrossDeviceApprovalError, type CrossDeviceApprover, type CrossDeviceApprovalRequest } from '../src/crossDeviceApprovalHost';
import { CrossDeviceApprovalStore } from '../src/crossDeviceApprovalStore';
import {
  crossDeviceApprovalChallengeBytes, crossDeviceApprovalDecisionBytes, CROSS_DEVICE_APPROVAL_TTL_MS, type CrossDeviceApprovalChallenge,
} from '../src/crossDeviceApprovalProtocol';
import { OpsRequestStore } from '../src/opsRequestStore';
import { verifyScreenWorkroomSignature } from '../src/screenWorkroomDirectProtocol';
import { parseWorkroomPeerApprovalChallenge, workroomPeerApprovalBytes, WORKROOM_PEER_APPROVAL_TTL_MS } from '../src/workroomPeerApprovalProtocol';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const hex = (n: number) => n.toString(16).padStart(64, '0');
const provider = { read: async () => Buffer.alloc(32, 7), create: async () => Buffer.alloc(32, 7) };

async function key() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return {
    raw, fingerprint: createHash('sha256').update(raw).digest('hex'),
    sign: async (bytes: Uint8Array) => Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new Uint8Array(bytes))).toString('base64url'),
  };
}

async function approvalFixture() {
  const root = mkdtempSync(join(tmpdir(), 'atz-xdev-approval-'));
  roots.push(root);
  const hostKey = await key(), phoneA = await key(), phoneB = await key();
  const state = { wall: 1_800_000_000_000, nonce: 100, revisions: { a: 1, b: 1 }, enrolled: { a: true, b: true }, boot: 50 };
  const devices = { a: { deviceId: id(201), enrollmentId: id(202) }, b: { deviceId: id(203), enrollmentId: id(204) } };
  const approvers = async (): Promise<CrossDeviceApprover[]> => [
    ...(state.enrolled.a ? [{ fingerprint: phoneA.fingerprint, publicKey: phoneA.raw, grantRevision: state.revisions.a, mobileDeviceId: devices.a.deviceId, mobileEnrollmentId: devices.a.enrollmentId }] : []),
    ...(state.enrolled.b ? [{ fingerprint: phoneB.fingerprint, publicKey: phoneB.raw, grantRevision: state.revisions.b, mobileDeviceId: devices.b.deviceId, mobileEnrollmentId: devices.b.enrollmentId }] : []),
  ];
  const ops = new OpsRequestStore(root, provider);
  const store = new CrossDeviceApprovalStore(ops, () => state.wall);
  const make = () => new CrossDeviceApprovalHost(id(1), {
    store, executorDeviceId: id(2), approvers, signChallenge: hostKey.sign, wallClock: () => state.wall,
    nonce: () => hex(state.nonce++), bootId: id(state.boot++),
  });
  const mobile = { a: { ...devices.a, biometricPublicKey: phoneA.raw }, b: { ...devices.b, biometricPublicKey: phoneB.raw } };
  const request = (over: Partial<CrossDeviceApprovalRequest> = {}): CrossDeviceApprovalRequest => ({
    approvalId: id(300), taskId: id(400), originDeviceId: id(500), rootKind: 'human', kind: 'action', action: 'git-push',
    projectLabel: 'ShadowLoop', summary: 'git push origin main · 커밋 3개', factsDigest: hex(9), ...over,
  });
  return { root, ops, store, hostKey, phoneA, phoneB, state, mobile, make, request };
}

const sign = async (phone: { sign(bytes: Uint8Array): Promise<string> }, challenge: CrossDeviceApprovalChallenge, decision: 'approve' | 'deny') =>
  ({ approvalId: challenge.approvalId, nonce: challenge.nonce, decision, signature: await phone.sign(crossDeviceApprovalDecisionBytes(challenge, decision)) });

test('one approval asks each enrolled phone with a host-signed challenge; one decision is spent once and cancels the sibling', async () => {
  const f = await approvalFixture(), host = f.make();
  const asked = await host.request(f.request());
  expect(asked).toMatchObject({ state: 'pending', channel: 'phone', tier: 'T2', approvers: 2, expiresAt: f.state.wall + CROSS_DEVICE_APPROVAL_TTL_MS.T2 });
  const inboxA = await host.inbox(f.mobile.a), inboxB = await host.inbox(f.mobile.b);
  expect(inboxA.registered).toBe(true);
  const cardA = inboxA.approvals[0]!, cardB = inboxB.approvals[0]!;
  if (cardA.card !== 'approve' || cardB.card !== 'approve') throw Error('expected approve cards');
  expect(cardA.nonce).not.toBe(cardB.nonce);
  expect(cardA.challenge.approverKeyFingerprint).toBe(f.phoneA.fingerprint);
  expect(await verifyScreenWorkroomSignature(f.hostKey.raw, crossDeviceApprovalChallengeBytes(cardA.challenge), cardA.signature)).toBe(true);
  // A retry of the same request is the same approval, not a second one.
  expect(await host.request(f.request())).toEqual(asked);

  const decision = await sign(f.phoneA, cardA.challenge, 'approve');
  expect(await host.decide(f.mobile.a, decision, id(900))).toMatchObject({ state: 'approved', outcome: 'decided' });
  expect(await host.decide(f.mobile.a, decision, id(900))).toMatchObject({ state: 'approved', outcome: 'already' });
  // The sibling on phone B is closed: B's own valid decision changes nothing.
  expect(await host.decide(f.mobile.b, await sign(f.phoneB, cardB.challenge, 'approve'), id(901))).toMatchObject({ state: 'cancelled', outcome: 'closed' });
  const after = await host.inbox(f.mobile.b);
  expect(after.approvals[0]).toMatchObject({ card: 'result', state: 'approved', decidedHere: false });

  expect(await host.consume(id(300), hex(9))).toMatchObject({ outcome: 'consumed' });
  expect(await host.consume(id(300), hex(9))).toMatchObject({ outcome: 'not-approved', state: 'consumed' });
  expect(await host.status(id(300))).toMatchObject({ state: 'consumed' });
});

test('the same approval ID with other content is a conflict, never a second approval', async () => {
  const f = await approvalFixture(), host = f.make();
  await host.request(f.request());
  expect(await host.request(f.request({ factsDigest: hex(10) }))).toEqual({ state: 'refused', code: 'APPROVAL_ID_CONFLICT' });
  expect(await host.request(f.request({ summary: 'git push origin dev' }))).toEqual({ state: 'refused', code: 'APPROVAL_ID_CONFLICT' });
});

test('restart: an earlier boot\'s pending approval expires and an unused approval becomes unknown; neither is decided or spent', async () => {
  const f = await approvalFixture(), first = f.make();
  await first.request(f.request());
  await first.request(f.request({ approvalId: id(301), taskId: id(401), factsDigest: hex(11) }));
  const cards = (await first.inbox(f.mobile.a)).approvals;
  const pending = cards.find(c => c.card === 'approve' && c.approvalId === id(300))!, approved = cards.find(c => c.card === 'approve' && c.approvalId === id(301))!;
  if (pending.card !== 'approve' || approved.card !== 'approve') throw Error('expected approve cards');
  await first.decide(f.mobile.a, await sign(f.phoneA, approved.challenge, 'approve'), id(902));

  const second = f.make();
  expect(second.bootId).not.toBe(first.bootId);
  expect(await second.status(id(300))).toMatchObject({ state: 'expired' });
  expect(await second.status(id(301))).toMatchObject({ state: 'unknown' });
  // The old boot's challenge, signed correctly, decides nothing now.
  expect(await second.decide(f.mobile.a, await sign(f.phoneA, pending.challenge, 'approve'), id(903))).toMatchObject({ outcome: 'closed', state: 'expired' });
  expect(await second.consume(id(301), hex(11))).toMatchObject({ outcome: 'unknown' });
  // Nor can the old process, still running, spend its approval after the new one took over.
  expect(await first.consume(id(301), hex(11))).toMatchObject({ outcome: 'unknown' });
});

test('a changed grant revision or changed facts supersede the approval instead of spending it', async () => {
  const f = await approvalFixture(), host = f.make();
  await host.request(f.request());
  const card = (await host.inbox(f.mobile.a)).approvals[0]!;
  if (card.card !== 'approve') throw Error('expected approve card');
  await host.decide(f.mobile.a, await sign(f.phoneA, card.challenge, 'approve'), id(904));
  expect(await host.consume(id(300), hex(10))).toEqual({ outcome: 'superseded', state: 'superseded' });
  expect(await host.consume(id(300), hex(9))).toMatchObject({ outcome: 'not-approved' });

  await host.request(f.request({ approvalId: id(310), taskId: id(410), factsDigest: hex(12) }));
  const next = (await host.inbox(f.mobile.a)).approvals.find(c => c.card === 'approve')!;
  if (next.card !== 'approve') throw Error('expected approve card');
  await host.decide(f.mobile.a, await sign(f.phoneA, next.challenge, 'approve'), id(905));
  f.state.revisions.a = 2; // re-enrolled at this Mac's screen
  expect(await host.consume(id(310), hex(12))).toEqual({ outcome: 'superseded', state: 'superseded' });

  // A pending challenge under an old revision is superseded too, and its decision changes nothing.
  await host.request(f.request({ approvalId: id(320), taskId: id(420), factsDigest: hex(13) }));
  const stale = (await host.inbox(f.mobile.b)).approvals.find(c => c.card === 'approve')!;
  if (stale.card !== 'approve') throw Error('expected approve card');
  f.state.revisions.b = 2;
  expect(await host.decide(f.mobile.b, await sign(f.phoneB, stale.challenge, 'approve'), id(906))).toMatchObject({ outcome: 'superseded' });
  expect(await host.consume(id(320), hex(13))).toMatchObject({ outcome: 'not-approved' });

  // The executor's facts moved on before anyone decided: every open approval of the task with other facts is superseded.
  await host.request(f.request({ approvalId: id(330), taskId: id(430), factsDigest: hex(14) }));
  expect(await host.supersedeFacts(id(430), hex(15))).toBe(2);
  expect(await host.status(id(330))).toMatchObject({ state: 'superseded' });
});

test('expiry is never an approval; a reused nonce, another phone, a stranger key, or another domain decides nothing', async () => {
  const f = await approvalFixture(), host = f.make();
  await host.request(f.request());
  await host.request(f.request({ approvalId: id(340), taskId: id(440), factsDigest: hex(16) }));
  const cards = (await host.inbox(f.mobile.a)).approvals.filter(c => c.card === 'approve');
  const [one, two] = cards as Extract<typeof cards[number], { card: 'approve' }>[];
  const signedOne = await sign(f.phoneA, one!.challenge, 'approve');
  // The signature over one challenge does not carry over to another nonce or approval.
  await expect(host.decide(f.mobile.a, { ...signedOne, approvalId: two!.approvalId, nonce: two!.nonce }, id(907))).rejects.toThrow('APPROVAL_SIGNATURE_INVALID');
  // An approval signature never counts as a denial.
  await expect(host.decide(f.mobile.a, { ...signedOne, decision: 'deny' }, id(908))).rejects.toThrow('APPROVAL_SIGNATURE_INVALID');
  // Phone B's valid key cannot decide phone A's row, and a stranger key is not enrolled.
  await expect(host.decide(f.mobile.b, await sign(f.phoneB, one!.challenge, 'approve'), id(909))).rejects.toThrow('APPROVAL_APPROVER_NOT_REGISTERED');
  const stranger = await key();
  await expect(host.decide({ ...f.mobile.a, biometricPublicKey: stranger.raw }, await sign(stranger, one!.challenge, 'approve'), id(910))).rejects.toThrow('APPROVAL_APPROVER_NOT_REGISTERED');
  // A Workroom peer approval signed by the right key, with the same nonce, is not a decision here.
  const peer = parseWorkroomPeerApprovalChallenge({
    controllerSessionId: id(11), requesterDeviceId: id(500), requesterKeyFingerprint: hex(12), workroomSessionId: id(300),
    approverKeyFingerprint: f.phoneA.fingerprint, grantRevision: 1, hostId: id(1), hostBootId: one!.challenge.hostBootId, requestId: id(400),
    nonce: one!.nonce, workroomLabel: 'ShadowLoop', issuedAt: f.state.wall, expiresAt: f.state.wall + WORKROOM_PEER_APPROVAL_TTL_MS,
  })!;
  await expect(host.decide(f.mobile.a, { ...signedOne, signature: await f.phoneA.sign(workroomPeerApprovalBytes(peer)) }, id(911))).rejects.toThrow('APPROVAL_SIGNATURE_INVALID');
  await expect(host.decide(f.mobile.a, { ...signedOne, signature: await f.phoneA.sign(crossDeviceApprovalChallengeBytes(one!.challenge)) }, id(912))).rejects.toThrow('APPROVAL_SIGNATURE_INVALID');
  await expect(host.decide(f.mobile.a, { ...signedOne, extra: true }, id(913))).rejects.toBeInstanceOf(CrossDeviceApprovalError);

  f.state.wall += CROSS_DEVICE_APPROVAL_TTL_MS.T2;
  expect(await host.decide(f.mobile.a, signedOne, id(914))).toMatchObject({ outcome: 'closed', state: 'expired' });
  expect(await host.consume(id(300), hex(9))).toMatchObject({ outcome: 'not-approved', state: 'expired' });
});

test('T3, an AI-rooted irreversible step, or no enrolled phone is shown as 「그 기기에서」 only, with no challenge to sign', async () => {
  const f = await approvalFixture(), host = f.make();
  const cut = await host.request(f.request({ action: 'command', command: { text: 'git push origin '.padEnd(96, 'x'), excerptWidth: 96 } }));
  expect(cut).toMatchObject({ state: 'pending', channel: 'device', tier: 'T3', reason: 'truncated', approvers: 0 });
  const ai = await host.request(f.request({ approvalId: id(350), taskId: id(450), rootKind: 'agent', factsDigest: hex(17) }));
  expect(ai).toMatchObject({ channel: 'device', tier: 'T2', approvers: 0 });
  const inbox = await host.inbox(f.mobile.a);
  expect(inbox.approvals.map(c => c.card)).toEqual(['on-device', 'on-device']);
  expect(inbox.approvals.every(c => !('challenge' in c))).toBe(true);
  // A start rooted in an AI is still a phone question: the sandboxed run guards its scope.
  expect(await host.request(f.request({ approvalId: id(360), taskId: id(460), kind: 'start', action: 'start', rootKind: 'agent', factsDigest: hex(18) })))
    .toMatchObject({ channel: 'phone', tier: 'T1', expiresAt: f.state.wall + CROSS_DEVICE_APPROVAL_TTL_MS.T1 });
  // Routine steps inside a started task are not asked again.
  expect(await host.request(f.request({ approvalId: id(370), action: 'command', command: { text: 'npm test' } }))).toMatchObject({ state: 'not-required', tier: 'T1' });
  f.state.enrolled = { a: false, b: false };
  expect(await host.request(f.request({ approvalId: id(380), taskId: id(480), factsDigest: hex(19) }))).toMatchObject({ channel: 'device', approvers: 0 });
  expect(await host.inbox(f.mobile.a)).toEqual({ registered: false, approvals: [] });
});

test('the ledger is encrypted at rest and lives in the OPS request file; the host has no executor dependency', async () => {
  const f = await approvalFixture(), host = f.make();
  await host.request(f.request({ summary: 'git push origin secret-branch-name' }));
  const files = readdirSync(f.root, { recursive: true }).map(String).filter(name => /ops-requests\.v1\.sqlite(-wal|-shm)?$/.test(name));
  expect(files.filter(name => name.endsWith('.sqlite'))).toHaveLength(1);
  const bytes = Buffer.concat(files.map(name => readFileSync(join(f.root, name))));
  expect(bytes.includes(Buffer.from('secret-branch-name'))).toBe(false);
  expect(bytes.includes(Buffer.from('cross_device_approvals'))).toBe(true);
  expect((await f.store.group(id(300)))[0]!.display.summary).toBe('git push origin secret-branch-name');
  // P1 decides and records only: no Workroom, OPS worker, terminal or executor import.
  const source = readFileSync(new URL('../src/crossDeviceApprovalHost.ts', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/from '\.\/([A-Za-z]+)'/g)].map(m => m[1]).sort();
  expect(imports).toEqual(['approvalRiskTier', 'crossDeviceApprovalProtocol', 'crossDeviceApprovalStore', 'screenWorkroomDirectProtocol', 'workroomPeerApprovalProtocol']);
});
