import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import golden from './fixtures/cross-device-approval-v1.json';
import {
  crossDeviceApprovalChallengeBytes, crossDeviceApprovalDecisionBytes, crossDeviceApprovalDisplayText, parseCrossDeviceApprovalChallenge,
  parseCrossDeviceApprovalDecision, parseSignedCrossDeviceApprovalChallenge, CROSS_DEVICE_APPROVAL_CHALLENGE_DOMAIN,
  CROSS_DEVICE_APPROVAL_DECISION_DOMAIN, CROSS_DEVICE_APPROVAL_TTL_MS, type CrossDeviceApprovalChallenge,
} from '../src/crossDeviceApprovalProtocol';
import { verifyScreenWorkroomSignature } from '../src/screenWorkroomDirectProtocol';
import {
  agentMobileConfirmationLabel, parseWorkroomPeerApprovalChallenge, workroomPeerApprovalBytes, workroomPeerChallengeBytes, AGENT_MOBILE_CONFIRMATION,
  WORKROOM_PEER_APPROVAL_TTL_MS,
} from '../src/workroomPeerApprovalProtocol';

const challenge = () => ({ ...golden.challenge }) as CrossDeviceApprovalChallenge;
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const hex = (value: number) => value.toString(16).padStart(64, '0');

async function key() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return {
    raw, fingerprint: createHash('sha256').update(raw).digest('hex'),
    sign: async (bytes: Uint8Array) => Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new Uint8Array(bytes))).toString('base64url'),
  };
}

test('golden bytes: own length-prefixed domain, every field in order, and the decision word inside the signed bytes', () => {
  const c = parseCrossDeviceApprovalChallenge(golden.challenge)!;
  expect(c).not.toBeNull();
  const bytes = Buffer.from(crossDeviceApprovalChallengeBytes(c));
  expect(bytes.toString('hex')).toBe(golden.challengeHex);
  expect(bytes.readUInt32BE(0)).toBe(Buffer.byteLength(CROSS_DEVICE_APPROVAL_CHALLENGE_DOMAIN));
  expect(bytes.subarray(4, 4 + bytes.readUInt32BE(0)).toString()).toBe('AgentsToZ cross-device approval challenge v1');
  expect(Buffer.from(crossDeviceApprovalDecisionBytes(c, 'approve')).toString('hex')).toBe(golden.approveHex);
  expect(Buffer.from(crossDeviceApprovalDecisionBytes(c, 'deny')).toString('hex')).toBe(golden.denyHex);
  const decision = Buffer.from(crossDeviceApprovalDecisionBytes(c, 'approve'));
  expect(decision.subarray(4, 4 + decision.readUInt32BE(0)).toString()).toBe(CROSS_DEVICE_APPROVAL_DECISION_DOMAIN);
  expect(golden.approveHex).not.toBe(golden.denyHex);
  // The summary is UTF-8 NFC as the device computed it, never re-encoded.
  expect(bytes.includes(Buffer.from('git push origin main · 커밋 3개'))).toBe(true);
});

test('strict parsing: exact keys, fixed TTL per tier, kind/tier/action consistency, and the label rules', () => {
  const ok = challenge();
  expect(parseCrossDeviceApprovalChallenge({ ...ok, extra: 1 })).toBeNull();
  const { summary: _drop, ...missing } = ok;
  expect(parseCrossDeviceApprovalChallenge(missing)).toBeNull();
  expect(parseCrossDeviceApprovalChallenge({ ...ok, expiresAt: ok.expiresAt + 1 })).toBeNull();
  expect(parseCrossDeviceApprovalChallenge({ ...ok, expiresAt: ok.issuedAt + CROSS_DEVICE_APPROVAL_TTL_MS.T1 })).toBeNull();
  expect(parseCrossDeviceApprovalChallenge({ ...ok, kind: 'start' })).toBeNull();
  expect(parseCrossDeviceApprovalChallenge({ ...ok, tier: 'T1', expiresAt: ok.issuedAt + CROSS_DEVICE_APPROVAL_TTL_MS.T1 })).toBeNull();
  expect(parseCrossDeviceApprovalChallenge({ ...ok, tier: 'T3' })).toBeNull();
  expect(parseCrossDeviceApprovalChallenge({ ...ok, action: 'shell' })).toBeNull();
  expect(parseCrossDeviceApprovalChallenge({ ...ok, kind: 'start', tier: 'T1', action: 'start', expiresAt: ok.issuedAt + CROSS_DEVICE_APPROVAL_TTL_MS.T1 })).not.toBeNull();
  // Principle 5: an irreversible step whose task no person started is never a phone challenge.
  expect(parseCrossDeviceApprovalChallenge({ ...ok, rootKind: 'agent' })).toBeNull();
  expect(parseCrossDeviceApprovalChallenge({ ...ok, kind: 'start', tier: 'T1', action: 'start', rootKind: 'agent', expiresAt: ok.issuedAt + CROSS_DEVICE_APPROVAL_TTL_MS.T1 })).not.toBeNull();
  expect(parseCrossDeviceApprovalChallenge({ ...ok, originDeviceId: ok.executorDeviceId })).toBeNull();
  expect(parseCrossDeviceApprovalChallenge({ ...ok, grantRevision: 0 })).toBeNull();
  expect(parseCrossDeviceApprovalChallenge({ ...ok, nonce: 'A'.repeat(64) })).toBeNull();
  for (const label of ['조용‮한 변경', 'Café', ' 앞 공백', 'a\nb', 'x​y', 'z ', '', 'a'.repeat(241), ''])
    expect(parseCrossDeviceApprovalChallenge({ ...ok, summary: label })).toBeNull();
  expect(parseCrossDeviceApprovalChallenge({ ...ok, summary: '한'.repeat(80) })).not.toBeNull();
  expect(parseCrossDeviceApprovalChallenge(Object.assign(Object.create({ evil: 1 }), ok))).toBeNull();
  expect(() => crossDeviceApprovalChallengeBytes({ ...ok, summary: 'a‮b' })).toThrow();
  expect(() => crossDeviceApprovalDecisionBytes(ok, 'maybe' as 'approve')).toThrow();
  expect(parseSignedCrossDeviceApprovalChallenge({ challenge: ok, signature: 'x' })).toBeNull();
  expect(parseCrossDeviceApprovalDecision({ approvalId: ok.approvalId, nonce: ok.nonce, decision: 'approve', signature: 'A'.repeat(85) + 'A' })).not.toBeNull();
  expect(parseCrossDeviceApprovalDecision({ approvalId: ok.approvalId, nonce: ok.nonce, decision: 'always', signature: 'A'.repeat(86) })).toBeNull();
  expect(parseCrossDeviceApprovalDecision({ approvalId: ok.approvalId, nonce: ok.nonce, decision: 'approve', signature: 'A'.repeat(86), extra: 1 })).toBeNull();
});

test('display text shows a hidden character instead of dropping it and cuts by bytes with an ellipsis', () => {
  expect(crossDeviceApprovalDisplayText('fix‮exe.txt')).toEqual({ text: 'fix�exe.txt', truncated: false });
  expect(crossDeviceApprovalDisplayText('Café  main\n')).toEqual({ text: 'Café main', truncated: false });
  const long = crossDeviceApprovalDisplayText('커밋'.repeat(100));
  expect(long.truncated).toBe(true);
  expect(long.text.endsWith('…')).toBe(true);
  expect(Buffer.byteLength(long.text)).toBeLessThanOrEqual(240);
  expect(parseCrossDeviceApprovalChallenge({ ...challenge(), summary: long.text })).not.toBeNull();
});

test('a signature from another domain, the challenge itself, or the other decision word never verifies as a decision', async () => {
  const approver = await key(), c = challenge();
  const approve = crossDeviceApprovalDecisionBytes(c, 'approve'), deny = crossDeviceApprovalDecisionBytes(c, 'deny');
  const signedApprove = await approver.sign(approve);
  expect(await verifyScreenWorkroomSignature(approver.raw, approve, signedApprove)).toBe(true);
  expect(await verifyScreenWorkroomSignature(approver.raw, deny, signedApprove)).toBe(false);
  expect(await verifyScreenWorkroomSignature(approver.raw, approve, await approver.sign(crossDeviceApprovalChallengeBytes(c)))).toBe(false);
  // The same key, the same fields where they overlap, under the Workroom peer approval and agent mobile confirmation domains.
  const peer = parseWorkroomPeerApprovalChallenge({
    controllerSessionId: id(11), requesterDeviceId: c.originDeviceId, requesterKeyFingerprint: hex(12), workroomSessionId: c.approvalId,
    approverKeyFingerprint: c.approverKeyFingerprint, grantRevision: c.grantRevision, hostId: c.hostId, hostBootId: c.hostBootId,
    requestId: c.taskId, nonce: c.nonce, workroomLabel: c.projectLabel, issuedAt: c.issuedAt, expiresAt: c.issuedAt + WORKROOM_PEER_APPROVAL_TTL_MS,
  })!;
  const mobile = parseWorkroomPeerApprovalChallenge({ ...peer, purpose: AGENT_MOBILE_CONFIRMATION, workroomLabel: agentMobileConfirmationLabel(peer.workroomSessionId) })!;
  expect(peer).not.toBeNull();
  expect(mobile).not.toBeNull();
  for (const foreign of [workroomPeerApprovalBytes(peer), workroomPeerChallengeBytes(peer), workroomPeerApprovalBytes(mobile), workroomPeerChallengeBytes(mobile)]) {
    const signature = await approver.sign(foreign);
    expect(await verifyScreenWorkroomSignature(approver.raw, approve, signature)).toBe(false);
    expect(await verifyScreenWorkroomSignature(approver.raw, deny, signature)).toBe(false);
  }
});
