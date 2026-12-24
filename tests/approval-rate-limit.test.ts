import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approvalRateVerdict, APPROVAL_RATE_LIMITS, type ApprovalRateRow } from '../src/approvalRateLimit';
import { CrossDeviceApprovalHost, type CrossDeviceApprovalRequest } from '../src/crossDeviceApprovalHost';
import { CrossDeviceApprovalStore } from '../src/crossDeviceApprovalStore';
import { crossDeviceApprovalDecisionBytes } from '../src/crossDeviceApprovalProtocol';
import { OpsRequestStore } from '../src/opsRequestStore';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const hex = (n: number) => n.toString(16).padStart(64, '0');
const row = (over: Partial<ApprovalRateRow>): ApprovalRateRow => ({
  approvalId: id(1), originKey: 'o', taskId: id(10), factsDigest: hex(1), state: 'expired', createdAt: 0, deniedByPerson: false, ...over,
});

test('pure verdicts: one open per origin and task, six an hour per origin, denied step auto-denied, three denials stop', () => {
  const now = 10 * 60 * 60_000, ask = { approvalId: id(99), originKey: 'o', taskId: id(10), factsDigest: hex(5), now };
  expect(approvalRateVerdict([], ask)).toEqual({ verdict: 'allow' });
  expect(approvalRateVerdict([row({ state: 'pending', createdAt: now - 1 })], ask)).toEqual({ verdict: 'refuse', code: 'APPROVAL_OPEN_EXISTS' });
  // The same approval's own rows (a retry) never count against it; another task of the same origin is not blocked by it.
  expect(approvalRateVerdict([row({ approvalId: id(99), state: 'pending', createdAt: now })], ask)).toEqual({ verdict: 'allow' });
  expect(approvalRateVerdict([row({ state: 'pending', taskId: id(11), createdAt: now })], ask)).toEqual({ verdict: 'allow' });
  const hour = Array.from({ length: 6 }, (_, n) => row({ approvalId: id(20 + n), taskId: id(30 + n), createdAt: now - 60_000 * n }));
  expect(approvalRateVerdict(hour, ask)).toEqual({ verdict: 'refuse', code: 'APPROVAL_RATE_LIMITED' });
  expect(approvalRateVerdict(hour, { ...ask, originKey: 'other' })).toEqual({ verdict: 'allow' });
  expect(approvalRateVerdict(hour.map(r => ({ ...r, createdAt: now - APPROVAL_RATE_LIMITS.windowMs })), ask)).toEqual({ verdict: 'allow' });
  // Two rows (two phones) of one approval count once.
  expect(approvalRateVerdict(hour.slice(0, 5).flatMap(r => [r, { ...r }]), ask)).toEqual({ verdict: 'allow' });
  expect(approvalRateVerdict([row({ factsDigest: hex(5), deniedByPerson: true, state: 'denied' })], ask)).toEqual({ verdict: 'auto-deny', code: 'APPROVAL_DENIED_BEFORE' });
  // A denial in another task, or an expiry, is not a denial of this step.
  expect(approvalRateVerdict([row({ factsDigest: hex(5), taskId: id(11), deniedByPerson: true })], ask)).toEqual({ verdict: 'allow' });
  expect(approvalRateVerdict([row({ factsDigest: hex(5), state: 'expired' })], ask)).toEqual({ verdict: 'allow' });
  const denials = [1, 2, 3].map(n => row({ approvalId: id(40 + n), factsDigest: hex(40 + n), deniedByPerson: true, state: 'denied' }));
  expect(approvalRateVerdict(denials, ask)).toEqual({ verdict: 'refuse', code: 'APPROVAL_TASK_STOPPED' });
  expect(approvalRateVerdict([], ask, true)).toEqual({ verdict: 'refuse', code: 'APPROVAL_TASK_STOPPED' });
});

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'atz-xdev-rate-'));
  roots.push(root);
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const sign = async (bytes: Uint8Array) => Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new Uint8Array(bytes))).toString('base64url');
  const fingerprint = createHash('sha256').update(raw).digest('hex');
  const state = { wall: 1_800_000_000_000, nonce: 1000 };
  const phone = { deviceId: id(201), enrollmentId: id(202), biometricPublicKey: raw };
  const host = new CrossDeviceApprovalHost(id(1), {
    store: new CrossDeviceApprovalStore(new OpsRequestStore(root, { read: async () => Buffer.alloc(32, 3), create: async () => Buffer.alloc(32, 3) }), () => state.wall),
    executorDeviceId: id(2), signChallenge: sign, wallClock: () => state.wall, nonce: () => hex(state.nonce++), bootId: id(3),
    approvers: async () => [{ fingerprint, publicKey: raw, grantRevision: 1, mobileDeviceId: phone.deviceId, mobileEnrollmentId: phone.enrollmentId }],
  });
  const request = (n: number, over: Partial<CrossDeviceApprovalRequest> = {}): CrossDeviceApprovalRequest => ({
    approvalId: id(300 + n), taskId: id(400), originDeviceId: id(500), rootKind: 'human', kind: 'action', action: 'git-push',
    projectLabel: 'ShadowLoop', summary: `git push origin main · ${n}`, factsDigest: hex(600 + n), ...over,
  });
  const deny = async (approvalId: string) => {
    const card = (await host.inbox(phone)).approvals.find(c => c.card === 'approve' && c.approvalId === approvalId);
    if (!card || card.card !== 'approve') throw Error('no card');
    return host.decide(phone, { approvalId, nonce: card.nonce, decision: 'deny', signature: await sign(crossDeviceApprovalDecisionBytes(card.challenge, 'deny')) }, null);
  };
  return { host, state, request, deny, phone };
}

test('a flood of twenty requests rings the phone once per task and at most six times an hour', async () => {
  const f = await setup();
  const sameTask = await Promise.all(Array.from({ length: 20 }, (_, n) => f.host.request(f.request(n))));
  expect(sameTask.filter(r => r.state === 'pending')).toHaveLength(1);
  expect(sameTask.filter(r => r.state === 'refused' && r.code === 'APPROVAL_OPEN_EXISTS')).toHaveLength(19);
  const otherTasks = [];
  for (let n = 20; n < 40; n += 1) otherTasks.push(await f.host.request(f.request(n, { taskId: id(700 + n) })));
  expect(otherTasks.filter(r => r.state === 'pending')).toHaveLength(5);
  expect(otherTasks.filter(r => r.state === 'refused' && r.code === 'APPROVAL_RATE_LIMITED')).toHaveLength(15);
  expect((await f.host.inbox(f.phone)).approvals.filter(c => c.card === 'approve')).toHaveLength(6);
  // Another origin device has its own budget; the hour passes and the origin may ask again.
  expect(await f.host.request(f.request(50, { taskId: id(950), originDeviceId: id(501) }))).toMatchObject({ state: 'pending' });
  f.state.wall += APPROVAL_RATE_LIMITS.windowMs + 1;
  expect(await f.host.request(f.request(51, { taskId: id(951) }))).toMatchObject({ state: 'pending' });
});

test('a denied step is auto-denied for the rest of the task, and the third denial stops the task', async () => {
  const f = await setup();
  await f.host.request(f.request(1));
  expect(await f.deny(id(301))).toMatchObject({ state: 'denied', taskStopped: false });
  // The same step again: denied without a phone card. Another task may still ask for it.
  expect(await f.host.request(f.request(2, { factsDigest: hex(601) }))).toEqual({ state: 'auto-denied', code: 'APPROVAL_DENIED_BEFORE' });
  expect((await f.host.inbox(f.phone)).approvals.filter(c => c.card === 'approve')).toHaveLength(0);
  expect(await f.host.request(f.request(3, { factsDigest: hex(601), taskId: id(401) }))).toMatchObject({ state: 'pending' });
  await f.host.request(f.request(4));
  expect(await f.deny(id(304))).toMatchObject({ taskStopped: false });
  await f.host.request(f.request(5));
  expect(await f.deny(id(305))).toMatchObject({ state: 'denied', taskStopped: true });
  expect(await f.host.taskStopped(id(400))).toBe(true);
  expect(await f.host.request(f.request(6))).toEqual({ state: 'refused', code: 'APPROVAL_TASK_STOPPED' });
  expect(await f.host.taskStopped(id(401))).toBe(false);
});
