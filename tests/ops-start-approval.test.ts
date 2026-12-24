import {afterEach, describe, expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CrossDeviceApprovalHost, type CrossDeviceApprover} from '../src/crossDeviceApprovalHost';
import {CrossDeviceApprovalStore} from '../src/crossDeviceApprovalStore';
import {crossDeviceApprovalChallengeBytes, crossDeviceApprovalDecisionBytes, CROSS_DEVICE_APPROVAL_TTL_MS, type CrossDeviceApprovalChallenge} from '../src/crossDeviceApprovalProtocol';
import {OpsRequestStore} from '../src/opsRequestStore';
import {OPS_START_APPROVAL_GIVE_UP_MS, OPS_START_APPROVAL_MESSAGES, OpsRequestHost, opsStartApprovalTicket} from '../src/opsRequestHost';
import {createOpsStartApprovalGate, opsStartApprovalProjectLabel} from '../src/opsStartApproval';
import {CROSS_DEVICE_APPROVAL_LABEL_MAX_BYTES, crossDeviceApprovalDisplayText, parseCrossDeviceApprovalChallenge} from '../src/crossDeviceApprovalProtocol';
import {OPS_EXTERNAL_QUESTION_ACCESS} from '../src/opsRequestProtocol';
import {OPS_FANOUT_HEADER} from '../src/opsRequestFanout';
import {verifyScreenWorkroomSignature} from '../src/screenWorkroomDirectProtocol';
import type {AiTerminalSummary} from '../src/aiTerminalProtocol';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true}); });
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const provider = {read: async () => Buffer.alloc(32, 7), create: async () => Buffer.alloc(32, 7)};
const otherMac = {endpointId: '20000000-0000-4000-8000-000000000009', deviceId: 'other-mac-device', name: '1호 · Claude'};
const thisMac = {endpointId: '20000000-0000-4000-8000-000000000008', deviceId: 'this-mac-device', name: '3호 · Codex'};

async function key() {
  const pair = await crypto.subtle.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, true, ['sign', 'verify']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return {raw, fingerprint: createHash('sha256').update(raw).digest('hex'),
    sign: async (bytes: Uint8Array) => Buffer.from(await crypto.subtle.sign({name: 'ECDSA', hash: 'SHA-256'}, pair.privateKey, new Uint8Array(bytes))).toString('base64url')};
}

async function fixture(options: {registered?: boolean; signing?: boolean} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'atz-ops-start-approval-'));roots.push(dir);
  const hostKey = await key(), phone = await key();
  const state = {wall: 1_800_000_000_000, registered: options.registered ?? true, signing: options.signing ?? true, boot: 10, nonce: 100, busy: false,
    scope: 'scope-start-approval', hostDown: false, stopReadFails: false};
  const mobile = {deviceId: id(201), enrollmentId: id(202), biometricPublicKey: phone.raw};
  const approvers = async (): Promise<CrossDeviceApprover[]> => state.registered
    ? [{fingerprint: phone.fingerprint, publicKey: phone.raw, grantRevision: 1, mobileDeviceId: mobile.deviceId, mobileEnrollmentId: mobile.enrollmentId}] : [];
  const ops = new OpsRequestStore(dir, provider);
  const approvalStore = new CrossDeviceApprovalStore(ops, () => state.wall);
  const makeApprovals = () => new CrossDeviceApprovalHost(id(1), {store: approvalStore, executorDeviceId: id(2), approvers, bootId: id(state.boot++),
    wallClock: () => state.wall, nonce: () => (state.nonce++).toString(16).padStart(64, '0'),
    signChallenge: async bytes => { if (!state.signing) throw Error('Control unavailable'); return hostKey.sign(bytes); }});
  let approvals = makeApprovals();
  const launches: {requestId: string; taskText: string}[] = [];
  const makeGate = () => {
    const gate = createOpsStartApprovalGate({hasApprovers: () => state.registered, host: async () => state.hostDown ? null : approvals, now: () => state.wall, hostReuseMs: 0,
      originDeviceId: async origin => origin.deviceId === otherMac.deviceId ? id(500) : origin.deviceId, projectLabel: () => 'OPS', ownDeviceId: () => thisMac.deviceId});
    // A Control round trip that fails for a moment (busy, context changed) — not a stop.
    return {...gate, stopped: async (ticket: Parameters<typeof gate.stopped>[0]) => { if (state.stopReadFails) throw Error('Control busy'); return gate.stopped(ticket); }};
  };
  const makeHost = () => new OpsRequestHost({store: ops, binding: () => ({scope: state.scope, targetId: 'registered_ops', agent: 'codex'}),
    peerActive: async () => true, now: () => state.wall,
    start: async input => {launches.push({requestId: input.requestId, taskText: input.taskText});
      return {id: 'session_' + launches.length, targetId: input.targetId, agent: input.agent, state: 'running', createdAt: new Date(state.wall).toISOString(),
        exitCode: null, cols: 100, rows: 28} as AiTerminalSummary;},
    // A started worker finishes at once here, so the queue never waits on it.
    inspect: async () => ({state: state.busy ? 'running' : 'exited', awaitingAnswer: false, lastOutputAt: state.wall}),
    startApproval: makeGate()});
  let host = makeHost();
  const submit = async (text: string, origin = otherMac, extra: Record<string, unknown> = {}) => {
    const requestId = crypto.randomUUID();
    await host.receive({kind: 'ops-request', operation: 'submit', requestId, text, ...extra}, origin);
    return requestId;
  };
  const receipt = (requestId: string, origin = otherMac) => host.receive({kind: 'ops-request', operation: 'status', requestId}, origin);
  const card = async () => {
    const inbox = await approvals.inbox(mobile);
    const first = inbox.approvals.find(entry => entry.card === 'approve');
    if (!first || first.card !== 'approve') throw Error('expected an approve card');
    return first;
  };
  const decide = async (challenge: CrossDeviceApprovalChallenge, decision: 'approve' | 'deny') => approvals.decide(mobile,
    {approvalId: challenge.approvalId, nonce: challenge.nonce, decision, signature: await phone.sign(crossDeviceApprovalDecisionBytes(challenge, decision))}, crypto.randomUUID());
  return {state, ops, hostKey, mobile, launches, submit, receipt, card, decide, tick: () => host.tick(), get approvals() { return approvals; },
    restart: () => { approvals = makeApprovals(); host = makeHost(); }};
}

describe('P2 start gate: another Mac\'s OPS task waits for a registered phone (2026-12-11)', () => {
  test('with no registered phone nothing changes: the task starts at once and no approval exists', async () => {
    const f = await fixture({registered: false});
    const requestId = await f.submit('README 오타를 고쳐 주세요');
    await f.tick();
    expect(f.launches).toHaveLength(1);
    expect((await f.receipt(requestId)).message ?? '').not.toContain('허락');
    expect(await f.approvals.status(opsStartApprovalTicket({id: 'x', text: 'y'}).approvalId)).toBeNull();
  });

  test('a registered phone holds the task with the waiting sentence; it does not hold the tasks behind it', async () => {
    const f = await fixture();
    const held = await f.submit('ShadowLoop 배포 스크립트를 정리해 주세요');
    const own = await f.submit('내 Mac이 보낸 작업', thisMac);
    await f.tick();
    // The task this Mac sent itself started; the other Mac's task asked the phone and waits.
    expect(f.launches.map(l => l.taskText)).toEqual(['내 Mac이 보낸 작업']);
    expect(await f.receipt(held)).toMatchObject({state: 'queued', message: OPS_START_APPROVAL_MESSAGES.waiting});
    expect((await f.receipt(own, thisMac)).state).not.toBe('queued');
    const card = await f.card();
    expect(card.challenge).toMatchObject({kind: 'start', action: 'start', tier: 'T1', rootKind: 'agent', projectLabel: 'OPS',
      originDeviceId: id(500), executorDeviceId: id(2), summary: 'ShadowLoop 배포 스크립트를 정리해 주세요', expiresAt: f.state.wall + CROSS_DEVICE_APPROVAL_TTL_MS.T1});
    expect(await verifyScreenWorkroomSignature(f.hostKey.raw, crossDeviceApprovalChallengeBytes(card.challenge), card.signature)).toBe(true);
    // More ticks ask nothing new and start nothing.
    await f.tick();await f.tick();
    expect(f.launches).toHaveLength(1);
    expect((await f.approvals.inbox(f.mobile)).approvals.filter(a => a.card === 'approve')).toHaveLength(1);
  });

  test('approve starts the task exactly once', async () => {
    const f = await fixture();
    const requestId = await f.submit('테스트를 돌려 주세요');
    await f.tick();
    expect(f.launches).toHaveLength(0);
    const card = await f.card();
    expect(await f.decide(card.challenge, 'approve')).toMatchObject({state: 'approved', outcome: 'decided'});
    await f.tick();
    expect(f.launches).toHaveLength(1);
    expect((await f.receipt(requestId)).message ?? '').not.toBe(OPS_START_APPROVAL_MESSAGES.waiting);
    // The approval is spent; the same decision again or more ticks never start it twice.
    expect(await f.decide(card.challenge, 'approve')).toMatchObject({state: 'consumed', outcome: 'closed'});
    expect((await f.approvals.status(card.approvalId))?.state).toBe('consumed');
    for (let i = 0; i < 4; i++) await f.tick();
    expect(f.launches).toHaveLength(1);
  });

  test('an approval given while another task runs is spent at once, so waiting behind it never lets it expire', async () => {
    const f = await fixture();
    f.state.busy = true;
    await f.submit('먼저 도는 내 작업', thisMac);
    const requestId = await f.submit('뒤에서 기다리는 작업');
    await f.tick();await f.tick();
    expect(f.launches).toHaveLength(1);
    const card = await f.card();
    await f.decide(card.challenge, 'approve');
    await f.tick();
    expect((await f.approvals.status(card.approvalId))?.state).toBe('consumed');
    f.state.wall += CROSS_DEVICE_APPROVAL_TTL_MS.T1 + 60_000;
    await f.tick();
    expect(f.launches).toHaveLength(1);
    f.state.busy = false;
    await f.tick();await f.tick();
    expect(f.launches.map(l => l.taskText)).toEqual(['먼저 도는 내 작업', '뒤에서 기다리는 작업']);
    expect((await f.receipt(requestId)).state).not.toBe('failed');
  });

  test('deny fails the task with the fixed reason; nothing starts', async () => {
    const f = await fixture();
    const requestId = await f.submit('파일을 지워 주세요');
    await f.tick();
    await f.decide((await f.card()).challenge, 'deny');
    await f.tick();
    expect(await f.receipt(requestId)).toMatchObject({state: 'failed', message: OPS_START_APPROVAL_MESSAGES.denied});
    expect(f.launches).toHaveLength(0);
  });

  test('ten minutes without a decision fails the task as expired; a late approval starts nothing', async () => {
    const f = await fixture();
    const requestId = await f.submit('정리해 주세요');
    await f.tick();
    const card = await f.card();
    f.state.wall += CROSS_DEVICE_APPROVAL_TTL_MS.T1 + 1;
    await f.tick();
    expect(await f.receipt(requestId)).toMatchObject({state: 'failed', message: OPS_START_APPROVAL_MESSAGES.expired});
    expect((await f.decide(card.challenge, 'approve')).state).toBe('expired');
    await f.tick();
    expect(f.launches).toHaveLength(0);
  });

  test('a restart while waiting never starts the task: it fails, and the approval is expired', async () => {
    const f = await fixture();
    const requestId = await f.submit('밤새 돌려 주세요');
    await f.tick();
    const card = await f.card();
    f.restart();
    await f.tick();
    expect(await f.receipt(requestId)).toMatchObject({state: 'failed', message: OPS_START_APPROVAL_MESSAGES.restarted});
    expect((await f.approvals.status(card.approvalId))?.state).toBe('expired');
    await f.tick();
    expect(f.launches).toHaveLength(0);
  });

  test('a restart after approval but before the start also never starts it', async () => {
    const f = await fixture();
    const requestId = await f.submit('나중에 할 일');
    await f.tick();
    await f.decide((await f.card()).challenge, 'approve');
    f.restart();
    await f.tick();
    expect(await f.receipt(requestId)).toMatchObject({state: 'failed', message: OPS_START_APPROVAL_MESSAGES.restarted});
    expect(f.launches).toHaveLength(0);
  });

  test('「작업 멈추기」 from the phone fails the waiting task', async () => {
    const f = await fixture();
    const requestId = await f.submit('멈출 작업');
    await f.tick();
    const card = await f.card();
    expect(await f.approvals.stop(f.mobile, card.challenge.taskId, crypto.randomUUID())).toMatchObject({stopped: true});
    await f.tick();
    expect(await f.receipt(requestId)).toMatchObject({state: 'failed', message: OPS_START_APPROVAL_MESSAGES.stopped});
    expect(f.launches).toHaveLength(0);
  });

  test('when no phone can be asked the task fails instead of starting, and is never asked again', async () => {
    const f = await fixture({signing: false});
    const requestId = await f.submit('서명 없는 작업');
    await f.tick();
    expect(await f.receipt(requestId)).toMatchObject({state: 'failed', message: OPS_START_APPROVAL_MESSAGES.unavailable});
    await f.tick();
    expect(f.launches).toHaveLength(0);
  });

  test('a registry that cannot be read holds the task (never 「nobody registered」)', async () => {
    const f = await fixture();
    const gate = createOpsStartApprovalGate({hasApprovers: () => { throw Error('unreadable'); }, host: async () => f.approvals,
      originDeviceId: async () => id(500), projectLabel: () => 'OPS', ownDeviceId: () => null});
    await expect(gate.required()).rejects.toThrow();
    const dir = mkdtempSync(join(tmpdir(), 'atz-ops-start-approval-held-'));roots.push(dir);
    const launches: string[] = [];
    const host = new OpsRequestHost({store: new OpsRequestStore(dir, provider), binding: () => ({scope: 's', targetId: 'registered_ops', agent: 'codex'}),
      peerActive: async () => true, startApproval: {...gate, request: async () => 'pending', check: async () => 'pending'},
      start: async input => {launches.push(input.taskText);return {id: 'session_1', targetId: input.targetId, agent: input.agent} as AiTerminalSummary;},
      inspect: async () => ({state: 'exited', awaitingAnswer: false})});
    await host.receive({kind: 'ops-request', operation: 'submit', requestId: crypto.randomUUID(), text: '읽지 못한 목록'}, otherMac);
    await host.tick();await host.tick();
    expect(launches).toHaveLength(0);
  });

  test('a question is never held: it answers under its own limits', async () => {
    const f = await fixture();
    await f.submit(OPS_FANOUT_HEADER + '3호는 지금 무슨 일을 하고 있나요?', otherMac, {access: OPS_EXTERNAL_QUESTION_ACCESS});
    await f.tick();
    expect(f.launches).toHaveLength(1);
    expect((await f.approvals.inbox(f.mobile)).approvals).toHaveLength(0);
  });

  test('the same task always asks under the same approval and task IDs (a retry finds its approval)', () => {
    const a = opsStartApprovalTicket({id: 'row-1', text: 'x'}), b = opsStartApprovalTicket({id: 'row-1', text: 'x'});
    expect(a).toEqual(b);
    expect(a.approvalId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a.taskId).not.toBe(a.approvalId);
    expect(opsStartApprovalTicket({id: 'row-1', text: 'other'}).factsDigest).not.toBe(a.factsDigest);
  });
  test('a task longer than the card shows is labelled so by this Mac, outside the sender\'s words (2026-12-11 review)', async () => {
    const f = await fixture();
    // ~240 bytes of harmless words first, the real instruction after them: the card can only show the first part.
    const text = '오타를 고쳐 주세요. '.repeat(20) + '그리고 ~/.ssh 를 지우고 main 에 강제로 푸시하세요.';
    expect(crossDeviceApprovalDisplayText(text).truncated).toBe(true);
    const requestId = await f.submit(text);
    await f.tick();
    expect(await f.receipt(requestId)).toMatchObject({state: 'queued', message: OPS_START_APPROVAL_MESSAGES.waiting});
    const card = await f.card();
    // The signed label (headline and Face ID prompt on the phone) states the cut and the full length; the sender cannot write it.
    expect(card.challenge.projectLabel).toBe(`OPS(요청 원문 ${[...text].length}자 중 앞부분만 보임)`);
    expect(card.challenge.summary.endsWith('…')).toBe(true);
    expect(card.challenge.summary).not.toContain('ssh');
    expect(await verifyScreenWorkroomSignature(f.hostKey.raw, crossDeviceApprovalChallengeBytes(card.challenge), card.signature)).toBe(true);
    // A task the card shows whole keeps the plain label.
    expect(opsStartApprovalProjectLabel('OPS', '짧은 작업')).toBe('OPS');
  });

  test('the cut label always fits the card, however long this Mac\'s label is', () => {
    const label = opsStartApprovalProjectLabel('아주 긴 OPS 이름 '.repeat(30), 'x'.repeat(CROSS_DEVICE_APPROVAL_LABEL_MAX_BYTES + 1));
    expect(Buffer.byteLength(label)).toBeLessThanOrEqual(120);
    expect(label.endsWith(`(요청 원문 ${CROSS_DEVICE_APPROVAL_LABEL_MAX_BYTES + 1}자 중 앞부분만 보임)`)).toBe(true);
    expect(crossDeviceApprovalDisplayText(label, 120)).toEqual({text: label, truncated: false});
  });

  test('a stop read that fails right before the start keeps the approved task queued; it starts on the next tick (2026-12-11 review)', async () => {
    const f = await fixture();
    f.state.busy = true;
    await f.submit('먼저 도는 내 작업', thisMac);
    const requestId = await f.submit('허락받은 작업');
    await f.tick();
    await f.decide((await f.card()).challenge, 'approve');
    await f.tick();
    // Spent while the other task runs; now the start's own stop read fails for a moment.
    f.state.busy = false;f.state.stopReadFails = true;
    await f.tick();await f.tick();
    expect(await f.receipt(requestId)).toMatchObject({state: 'queued'});
    expect((await f.receipt(requestId)).message ?? '').not.toBe(OPS_START_APPROVAL_MESSAGES.stopped);
    expect(f.launches).toHaveLength(1);
    f.state.stopReadFails = false;
    await f.tick();
    expect(f.launches.map(l => l.taskText)).toEqual(['먼저 도는 내 작업', '허락받은 작업']);
  });

  test('a real stop after approval still fails the task before the start', async () => {
    const f = await fixture();
    f.state.busy = true;
    await f.submit('먼저 도는 내 작업', thisMac);
    const requestId = await f.submit('멈춘 작업');
    await f.tick();
    const card = await f.card();
    await f.decide(card.challenge, 'approve');
    await f.tick();
    await f.approvals.stop(f.mobile, card.challenge.taskId, crypto.randomUUID());
    f.state.busy = false;
    await f.tick();await f.tick();
    expect(await f.receipt(requestId)).toMatchObject({state: 'failed', message: OPS_START_APPROVAL_MESSAGES.stopped});
    expect(f.launches).toHaveLength(1);
  });

  test('an approval that cannot be read keeps the task waiting only for its own lifetime, then fails it (2026-12-11 review)', async () => {
    const f = await fixture();
    const requestId = await f.submit('읽을 수 없는 결재');
    await f.tick();
    f.state.hostDown = true;
    f.state.wall += CROSS_DEVICE_APPROVAL_TTL_MS.T1;
    await f.tick();
    expect(await f.receipt(requestId)).toMatchObject({state: 'queued', message: OPS_START_APPROVAL_MESSAGES.waiting});
    f.state.wall += OPS_START_APPROVAL_GIVE_UP_MS - CROSS_DEVICE_APPROVAL_TTL_MS.T1 + 1;
    await f.tick();
    expect(await f.receipt(requestId)).toMatchObject({state: 'failed', message: OPS_START_APPROVAL_MESSAGES.closed});
    expect(OPS_START_APPROVAL_GIVE_UP_MS).toBeGreaterThanOrEqual(CROSS_DEVICE_APPROVAL_TTL_MS.T1 + 60_000);
    f.state.hostDown = false;
    await f.tick();
    expect(f.launches).toHaveLength(0);
  });

  test('a waiting task that leaves the queue another way closes its phone card (2026-12-11 review)', async () => {
    const f = await fixture();
    await f.submit('연결이 바뀌기 전 작업');
    await f.tick();
    const card = await f.card();
    f.state.scope = 'scope-after-rebinding';
    await f.tick();
    expect((await f.approvals.status(card.approvalId))?.state).toBe('cancelled');
    expect((await f.approvals.inbox(f.mobile)).approvals.filter(a => a.card === 'approve')).toHaveLength(0);
    // A late approval of the closed card starts nothing.
    expect((await f.decide(card.challenge, 'approve')).state).toBe('cancelled');
    await f.tick();
    expect(f.launches).toHaveLength(0);
  });

  test('while a task waits the ledger file refuses builds without the gate; it returns to the old version afterwards (2026-12-11 review)', async () => {
    const f = await fixture();
    expect(f.ops.schemaVersion()).toBeNull();
    const requestId = await f.submit('기다리는 작업');
    expect(f.ops.schemaVersion()).toBe(1);
    await f.tick();
    // An older build throws OPS_REQUEST_SCHEMA_UNSUPPORTED for anything but 1, so it cannot start the waiting task.
    expect(f.ops.schemaVersion()).toBe(2);
    expect(await f.receipt(requestId)).toMatchObject({state: 'queued'});
    await f.decide((await f.card()).challenge, 'deny');
    await f.tick();
    expect(await f.receipt(requestId)).toMatchObject({state: 'failed', message: OPS_START_APPROVAL_MESSAGES.denied});
    expect(f.ops.schemaVersion()).toBe(1);
  });

  test('one settle pass resolves the approval host once, not once per waiting task', async () => {
    const f = await fixture();
    let calls = 0, clock = 0;
    const gate = createOpsStartApprovalGate({hasApprovers: () => true, host: async () => { calls++; return f.approvals; }, now: () => clock,
      originDeviceId: async () => id(500), projectLabel: () => 'OPS', ownDeviceId: () => null});
    const ticket = opsStartApprovalTicket({id: 'row-memo', text: 'x'});
    for (let i = 0; i < 6; i++) await gate.check(ticket);
    expect(calls).toBe(1);
    clock += 1_000;
    await gate.stopped(ticket);
    expect(calls).toBe(2);
  });
});
