import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CrossDeviceApprovalStore, type CrossDeviceApprovalRow } from '../src/crossDeviceApprovalStore';
import { OpsRequestStore } from '../src/opsRequestStore';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const hex = (n: number) => n.toString(16).padStart(64, '0');
const DAY = 24 * 60 * 60_000;

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'atz-xdev-store-'));
  roots.push(root);
  const clock = { now: 1_800_000_000_000 };
  const ops = new OpsRequestStore(root, { read: async () => Buffer.alloc(32, 1), create: async () => Buffer.alloc(32, 1) });
  const store = new CrossDeviceApprovalStore(ops, () => clock.now);
  const row = (n: number, over: Partial<CrossDeviceApprovalRow> = {}): CrossDeviceApprovalRow => ({
    nonce: hex(n), approvalId: id(100 + n), taskId: id(200), originKey: hex(1), factsDigest: hex(300 + n), channel: 'phone',
    approverKeyFingerprint: hex(2), grantRevision: 1, state: 'pending', bootId: id(9), createdAt: clock.now, expiresAt: clock.now + 600_000,
    challenge: null, hostSignature: null,
    display: { kind: 'start', tier: 'T1', action: 'start', rootKind: 'human', projectLabel: 'P', summary: 'S', reason: 'allow-listed' },
    requestDigest: hex(400 + n), decision: null, deniedByPerson: false, ...over,
  });
  return { ops, store, clock, row };
}

test('recover closes only earlier boots: pending → expired, approved → unknown; this boot is untouched', async () => {
  const f = setup();
  await f.store.admit([f.row(1)]);
  await f.store.admit([f.row(2, { taskId: id(201) })]);
  await f.store.decide(hex(2), 'approve', 'A'.repeat(86), null, id(9));
  await f.store.admit([f.row(3, { taskId: id(202), bootId: id(10) })]);
  expect(await f.store.recover(id(10))).toEqual({ expired: 1, unknown: 1 });
  expect((await f.store.group(id(101)))[0]!.state).toBe('expired');
  expect((await f.store.group(id(102)))[0]!.state).toBe('unknown');
  expect((await f.store.group(id(103)))[0]!.state).toBe('pending');
  expect(await f.store.recover(id(10))).toEqual({ expired: 0, unknown: 0 });
});

test('a decision is recorded once, closes its siblings, and only a phone row in this boot can take it', async () => {
  const f = setup();
  await f.store.admit([f.row(1), f.row(2, { approvalId: id(101), requestDigest: hex(401), approverKeyFingerprint: hex(3) })]);
  expect(await f.store.decide(hex(1), 'deny', 'B'.repeat(86), id(50), id(8))).toMatchObject({ outcome: 'closed' });
  // A decision that reaches a row of another boot closes that row instead of deciding it.
  expect((await f.store.group(id(101))).map(row => row.state)).toEqual(['expired', 'pending']);
  const g = setup();
  await g.store.admit([g.row(1), g.row(2, { approvalId: id(101), requestDigest: hex(401), approverKeyFingerprint: hex(3) })]);
  expect(await g.store.decide(hex(1), 'deny', 'B'.repeat(86), id(50), id(9))).toMatchObject({ outcome: 'decided', row: { state: 'denied', deniedByPerson: true } });
  expect(await g.store.decide(hex(1), 'deny', 'B'.repeat(86), id(50), id(9))).toMatchObject({ outcome: 'already' });
  expect(await g.store.decide(hex(1), 'approve', 'C'.repeat(86), id(51), id(9))).toMatchObject({ outcome: 'closed' });
  expect(await g.store.decide(hex(2), 'approve', 'C'.repeat(86), id(52), id(9))).toMatchObject({ outcome: 'closed', row: { state: 'cancelled' } });
  await g.store.admit([g.row(5, { taskId: id(205), channel: 'device', approverKeyFingerprint: null, grantRevision: null })]);
  expect(await g.store.decide(hex(5), 'approve', 'C'.repeat(86), id(53), id(9))).toMatchObject({ outcome: 'closed', row: { state: 'pending' } });
  expect(await g.store.decide(hex(77), 'approve', 'C'.repeat(86), id(54), id(9))).toEqual({ outcome: 'missing' });
});

test('admission rejects mixed groups; a stop cancels the task\'s open rows and is found by its operation', async () => {
  const f = setup();
  expect(await f.store.admit([f.row(1), f.row(2)])).toEqual({ outcome: 'conflict' });
  expect(await f.store.admit([])).toEqual({ outcome: 'conflict' });
  await f.store.admit([f.row(3)]);
  expect(await f.store.stopTask(id(200), 'phone', id(60))).toEqual({ fresh: true });
  expect(await f.store.stopTask(id(200), 'phone', id(61))).toEqual({ fresh: false });
  expect((await f.store.group(id(103)))[0]!.state).toBe('cancelled');
  expect(await f.store.stopOperation(id(60))).toEqual({ taskId: id(200), at: f.clock.now });
  expect(await f.store.stopOperation(id(61))).toBeNull();
  expect(await f.store.admit([f.row(4)])).toMatchObject({ outcome: 'rate', verdict: { code: 'APPROVAL_TASK_STOPPED' } });
});

test('expiry happens on wall time; closed rows go after thirty days, open ones never by age', async () => {
  const f = setup();
  await f.store.admit([f.row(1)]);
  await f.store.admit([f.row(2, { taskId: id(201), expiresAt: f.clock.now + 90 * DAY })]);
  f.clock.now += 600_000;
  expect((await f.store.group(id(101)))[0]!.state).toBe('expired');
  f.clock.now += 31 * DAY;
  expect(await f.store.group(id(101))).toEqual([]);
  expect((await f.store.group(id(102)))[0]!.state).toBe('pending');
  // The OPS task ledger in the same file is unaffected by the side table.
  expect(await f.ops.list(null)).toEqual([]);
});
