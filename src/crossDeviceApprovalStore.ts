import type { Database } from 'bun:sqlite';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { ApprovalTier, ApprovalTierReason } from './approvalRiskTier';
import { approvalRateVerdict, approvalTaskDenials, APPROVAL_RATE_LIMITS, type ApprovalRateRow, type ApprovalRateVerdict } from './approvalRateLimit';
import type {
  CrossDeviceApprovalAction, CrossDeviceApprovalChallenge, CrossDeviceApprovalDecisionValue, CrossDeviceApprovalKind, CrossDeviceApprovalRoot,
} from './crossDeviceApprovalProtocol';
import type { OpsRequestStore } from './opsRequestStore';

/**
 * 결재 장부 (docs/plans/cross-device-mobile-approval-2026-12-11.md B-4 P1). Persistent and encrypted, in its own table of
 * the OPS request file (`OpsRequestStore.sideTable`), so the record of who approved what sits with the task.
 *
 * - One approval (`approvalId`) has one row per approver phone (its own nonce), or one `device` row when no phone may
 *   approve it. A decision on one row cancels its siblings.
 * - Restart: a row of an earlier boot that was still `pending` becomes `expired`, and an `approved` one that was not used
 *   becomes `unknown` — an approval never outlives the process that asked for it, and is never used after a restart.
 * - `consume` is the only way an approval is spent, once. A change of the approver's grant revision or of the action's
 *   facts makes the approval `superseded` instead.
 * - Expiry is never an approval: a `pending` or `approved` row past its time becomes `expired`.
 */
export type CrossDeviceApprovalState = 'pending' | 'approved' | 'consumed' | 'denied' | 'expired' | 'cancelled' | 'superseded' | 'unknown';
export type CrossDeviceApprovalChannel = 'phone' | 'device';
export interface CrossDeviceApprovalDisplay {
  kind: CrossDeviceApprovalKind; tier: Exclude<ApprovalTier, 'T0'>; action: CrossDeviceApprovalAction; rootKind: CrossDeviceApprovalRoot;
  projectLabel: string; summary: string; reason: ApprovalTierReason;
}
export interface CrossDeviceApprovalRow {
  nonce: string; approvalId: string; taskId: string; originKey: string; factsDigest: string; channel: CrossDeviceApprovalChannel;
  approverKeyFingerprint: string | null; grantRevision: number | null;
  state: CrossDeviceApprovalState; bootId: string; createdAt: number; expiresAt: number;
  challenge: CrossDeviceApprovalChallenge | null; hostSignature: string | null;
  display: CrossDeviceApprovalDisplay;
  /** Digest of the normalized request: the same approvalId with other content is a conflict, never a new approval. */
  requestDigest: string;
  decision: { value: CrossDeviceApprovalDecisionValue; signature: string; at: number; operationId: string | null } | null;
  deniedByPerson: boolean;
}
export type CrossDeviceApprovalAdmission =
  | { outcome: 'created' | 'existing'; rows: CrossDeviceApprovalRow[] }
  | { outcome: 'conflict' }
  | { outcome: 'rate'; verdict: Exclude<ApprovalRateVerdict, { verdict: 'allow' }> };
export type CrossDeviceApprovalDecideResult =
  | { outcome: 'decided' | 'already'; row: CrossDeviceApprovalRow; taskStopped: boolean }
  | { outcome: 'closed'; row: CrossDeviceApprovalRow }
  | { outcome: 'missing' };
export type CrossDeviceApprovalConsumeResult =
  | { outcome: 'consumed'; row: CrossDeviceApprovalRow }
  | { outcome: 'superseded' | 'unknown' | 'not-approved' | 'stopped'; state: CrossDeviceApprovalState | 'missing' };

const OPEN = ['pending', 'approved'] as const;
const RETENTION_MS = 30 * 24 * 60 * 60_000, MAX_ROWS = 4096;
const SCHEMA = `CREATE TABLE IF NOT EXISTS cross_device_approvals(nonce TEXT PRIMARY KEY,approval_id TEXT NOT NULL,task_id TEXT NOT NULL,origin_key TEXT NOT NULL,state TEXT NOT NULL,boot_id TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,iv BLOB NOT NULL,body BLOB NOT NULL,tag BLOB NOT NULL);
CREATE INDEX IF NOT EXISTS cross_device_approvals_group ON cross_device_approvals(approval_id);
CREATE INDEX IF NOT EXISTS cross_device_approvals_task ON cross_device_approvals(task_id);
CREATE INDEX IF NOT EXISTS cross_device_approvals_origin ON cross_device_approvals(origin_key,created_at);
CREATE TABLE IF NOT EXISTS cross_device_task_stops(task_id TEXT PRIMARY KEY,at INTEGER NOT NULL,reason TEXT NOT NULL,operation_id TEXT);`;
type Stored = { nonce: string; iv: Uint8Array; body: Uint8Array; tag: Uint8Array };

class Ledger {
  constructor(readonly db: Database, private readonly key: Buffer, readonly now: number) {}
  private aad(nonce: string) { return Buffer.from('agentstoz-cross-device-approval-v1\0' + nonce); }
  decode(row: Stored): CrossDeviceApprovalRow {
    const cipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(row.iv));
    cipher.setAAD(this.aad(row.nonce)); cipher.setAuthTag(Buffer.from(row.tag));
    const plain = Buffer.concat([cipher.update(Buffer.from(row.body)), cipher.final()]);
    try {
      const value = JSON.parse(plain.toString('utf8')) as CrossDeviceApprovalRow;
      if (value.nonce !== row.nonce) throw Error('CROSS_DEVICE_APPROVAL_CORRUPT');
      return value;
    } finally { plain.fill(0); }
  }
  write(row: CrossDeviceApprovalRow) {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(this.aad(row.nonce));
    const plain = Buffer.from(JSON.stringify(row));
    try {
      const body = Buffer.concat([cipher.update(plain), cipher.final()]);
      // An upsert keeps the row's rowid, so a group's rows stay in the order they were asked.
      this.db.query('INSERT INTO cross_device_approvals VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(nonce) DO UPDATE SET state=excluded.state,boot_id=excluded.boot_id,expires_at=excluded.expires_at,iv=excluded.iv,body=excluded.body,tag=excluded.tag').run(
        row.nonce, row.approvalId, row.taskId, row.originKey, row.state, row.bootId, row.createdAt, row.expiresAt, iv, body, cipher.getAuthTag());
    } finally { plain.fill(0); }
  }
  select(where: string, ...values: (string | number)[]): CrossDeviceApprovalRow[] {
    return (this.db.query(`SELECT nonce,iv,body,tag FROM cross_device_approvals WHERE ${where} ORDER BY created_at,rowid`).all(...values) as Stored[])
      .map(row => this.decode(row));
  }
  get(nonce: string) { return this.select('nonce=?', nonce)[0] ?? null; }
  group(approvalId: string) { return this.select('approval_id=?', approvalId); }
  set(row: CrossDeviceApprovalRow, state: CrossDeviceApprovalState) { if (row.state !== state) { row.state = state; this.write(row); } }
  /** Wall-clock expiry and bounded retention, at the start of every transaction. */
  maintain() {
    for (const row of this.select(`state IN ('pending','approved') AND expires_at<=?`, this.now)) this.set(row, 'expired');
    this.db.query(`DELETE FROM cross_device_approvals WHERE state NOT IN ('pending','approved') AND created_at<?`).run(this.now - RETENTION_MS);
    const excess = (this.db.query('SELECT COUNT(*) AS n FROM cross_device_approvals').get() as { n: number }).n - MAX_ROWS;
    if (excess > 0) this.db.query(`DELETE FROM cross_device_approvals WHERE nonce IN (SELECT nonce FROM cross_device_approvals WHERE state NOT IN ('pending','approved') ORDER BY created_at,rowid LIMIT ?)`).run(excess);
  }
  stopped(taskId: string) { return !!this.db.query('SELECT 1 FROM cross_device_task_stops WHERE task_id=?').get(taskId); }
  stop(taskId: string, reason: string, operationId: string | null): boolean {
    const fresh = this.db.query('INSERT OR IGNORE INTO cross_device_task_stops VALUES(?,?,?,?)').run(taskId, this.now, reason, operationId).changes > 0;
    for (const row of this.select(`task_id=? AND state IN ('pending','approved')`, taskId)) this.set(row, 'cancelled');
    return fresh;
  }
}
const rateRow = (row: CrossDeviceApprovalRow): ApprovalRateRow => ({
  approvalId: row.approvalId, originKey: row.originKey, taskId: row.taskId, factsDigest: row.factsDigest,
  state: row.state, createdAt: row.createdAt, deniedByPerson: row.deniedByPerson,
});
const isOpen = (row: CrossDeviceApprovalRow) => (OPEN as readonly string[]).includes(row.state);

export class CrossDeviceApprovalStore {
  constructor(private readonly ops: OpsRequestStore, private readonly clock: () => number = Date.now) {}
  private run<T>(work: (ledger: Ledger) => T): Promise<T> {
    return this.ops.sideTable(SCHEMA, (db, key) => {
      const ledger = new Ledger(db, key, this.clock());
      ledger.maintain();
      return work(ledger);
    });
  }

  /** At host start: nothing a previous process asked for, or approved, can be decided or used by this one. */
  recover(bootId: string): Promise<{ expired: number; unknown: number }> {
    return this.run(ledger => {
      let expired = 0, unknown = 0;
      for (const row of ledger.select(`boot_id<>? AND state IN ('pending','approved')`, bootId)) {
        if (row.state === 'pending') { ledger.set(row, 'expired'); expired += 1; } else { ledger.set(row, 'unknown'); unknown += 1; }
      }
      return { expired, unknown };
    });
  }

  admit(rows: readonly CrossDeviceApprovalRow[]): Promise<CrossDeviceApprovalAdmission> {
    const first = rows[0];
    if (!first || rows.some(row => row.approvalId !== first.approvalId || row.requestDigest !== first.requestDigest)) return Promise.resolve({ outcome: 'conflict' });
    return this.run(ledger => {
      const existing = ledger.group(first.approvalId);
      if (existing.length) return existing[0]!.requestDigest === first.requestDigest ? { outcome: 'existing', rows: existing } : { outcome: 'conflict' };
      const history = ledger.select('(origin_key=? AND created_at>?) OR task_id=?', first.originKey, ledger.now - APPROVAL_RATE_LIMITS.windowMs, first.taskId);
      const verdict = approvalRateVerdict(history.map(rateRow),
        { approvalId: first.approvalId, originKey: first.originKey, taskId: first.taskId, factsDigest: first.factsDigest, now: ledger.now },
        ledger.stopped(first.taskId));
      if (verdict.verdict !== 'allow') return { outcome: 'rate', verdict };
      for (const row of rows) ledger.write(row);
      return { outcome: 'created', rows: [...rows] };
    });
  }

  decide(nonce: string, value: CrossDeviceApprovalDecisionValue, signature: string, operationId: string | null, bootId: string): Promise<CrossDeviceApprovalDecideResult> {
    return this.run(ledger => {
      const row = ledger.get(nonce);
      if (!row) return { outcome: 'missing' };
      if (row.decision) {
        return row.decision.value === value && row.decision.signature === signature
          ? { outcome: 'already', row, taskStopped: ledger.stopped(row.taskId) } : { outcome: 'closed', row };
      }
      if (row.state !== 'pending' || row.channel !== 'phone') return { outcome: 'closed', row };
      if (row.bootId !== bootId) { ledger.set(row, 'expired'); return { outcome: 'closed', row }; }
      row.decision = { value, signature, at: ledger.now, operationId };
      row.deniedByPerson = value === 'deny';
      row.state = value === 'approve' ? 'approved' : 'denied';
      ledger.write(row);
      for (const sibling of ledger.group(row.approvalId)) if (sibling.nonce !== nonce && sibling.state === 'pending') ledger.set(sibling, 'cancelled');
      if (value === 'deny' && approvalTaskDenials(ledger.select('task_id=?', row.taskId).map(rateRow), row.taskId) >= APPROVAL_RATE_LIMITS.denialsStopTask)
        ledger.stop(row.taskId, 'denials', null);
      return { outcome: 'decided', row, taskStopped: ledger.stopped(row.taskId) };
    });
  }

  /**
   * Spends the one approved row of `approvalId`. `revision(fingerprint)` is the approver's current grant revision as
   * the host read it just before (null when no longer registered).
   */
  consume(approvalId: string, factsDigest: string, bootId: string, revision: (fingerprint: string) => number | null): Promise<CrossDeviceApprovalConsumeResult> {
    return this.run(ledger => {
      const group = ledger.group(approvalId);
      const approved = group.find(row => row.state === 'approved');
      if (!approved) {
        const state = group.find(row => row.state === 'consumed' || row.state === 'unknown')?.state ?? group.find(row => row.decision)?.state ??
          group.find(isOpen)?.state ?? group[0]?.state ?? 'missing';
        return { outcome: state === 'unknown' ? 'unknown' : 'not-approved', state };
      }
      if (approved.bootId !== bootId) { ledger.set(approved, 'unknown'); return { outcome: 'unknown', state: 'unknown' }; }
      if (ledger.stopped(approved.taskId)) {
        for (const row of group) if (isOpen(row)) ledger.set(row, 'cancelled');
        return { outcome: 'stopped', state: 'cancelled' };
      }
      if (approved.factsDigest !== factsDigest || !approved.approverKeyFingerprint || revision(approved.approverKeyFingerprint) !== approved.grantRevision) {
        for (const row of group) if (isOpen(row)) ledger.set(row, 'superseded');
        return { outcome: 'superseded', state: 'superseded' };
      }
      ledger.set(approved, 'consumed');
      for (const row of group) if (row !== approved && isOpen(row)) ledger.set(row, 'cancelled');
      return { outcome: 'consumed', row: approved };
    });
  }

  /** An approver whose enrollment changed (re-registered, revoked) can no longer decide what it was asked under the old one. */
  supersedeApprovers(current: ReadonlyMap<string, number>): Promise<number> {
    return this.run(ledger => {
      let count = 0;
      for (const row of ledger.select(`state IN ('pending','approved')`)) {
        if (row.channel !== 'phone' || !row.approverKeyFingerprint || current.get(row.approverKeyFingerprint) === row.grantRevision) continue;
        ledger.set(row, 'superseded'); count += 1;
      }
      return count;
    });
  }

  /** The step's facts changed (another commit, another remote): what the owner saw is no longer what would run. */
  supersedeFacts(taskId: string, factsDigest: string): Promise<number> {
    return this.run(ledger => {
      let count = 0;
      for (const row of ledger.select(`task_id=? AND state IN ('pending','approved')`, taskId)) {
        if (row.factsDigest === factsDigest) continue;
        ledger.set(row, 'superseded'); count += 1;
      }
      return count;
    });
  }

  cancel(approvalId: string): Promise<CrossDeviceApprovalRow[]> {
    return this.run(ledger => {
      const group = ledger.group(approvalId);
      for (const row of group) if (isOpen(row)) ledger.set(row, 'cancelled');
      return group;
    });
  }

  stopTask(taskId: string, reason: 'phone' | 'device' | 'denials', operationId: string | null): Promise<{ fresh: boolean }> {
    return this.run(ledger => ({ fresh: ledger.stop(taskId, reason, operationId) }));
  }

  taskStopped(taskId: string): Promise<boolean> { return this.run(ledger => ledger.stopped(taskId)); }
  group(approvalId: string): Promise<CrossDeviceApprovalRow[]> { return this.run(ledger => ledger.group(approvalId)); }
  /** Rows the phone inbox may show: open ones, and ones closed within `recentMs` for the 「처리 결과」 card. */
  recent(recentMs: number): Promise<CrossDeviceApprovalRow[]> {
    return this.run(ledger => ledger.select(`state IN ('pending','approved') OR created_at>?`, ledger.now - recentMs));
  }
  stopOperation(operationId: string): Promise<{ taskId: string; at: number } | null> {
    return this.run(ledger => {
      const row = ledger.db.query('SELECT task_id AS taskId,at FROM cross_device_task_stops WHERE operation_id=?').get(operationId) as { taskId: string; at: number } | null;
      return row ? { ...row } : null;
    });
  }
}
