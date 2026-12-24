import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { approvalPhoneApprovable, approvalTierForAction, type ApprovalCommandSource, type ApprovalTier, type ApprovalTierReason } from './approvalRiskTier';
import {
  crossDeviceApprovalChallengeBytes, crossDeviceApprovalDecisionBytes, crossDeviceApprovalDisplayText, parseCrossDeviceApprovalChallenge,
  parseCrossDeviceApprovalDecision, CROSS_DEVICE_APPROVAL_ACTIONS, CROSS_DEVICE_APPROVAL_TTL_MS,
  type CrossDeviceApprovalAction, type CrossDeviceApprovalChallenge, type CrossDeviceApprovalKind, type CrossDeviceApprovalRoot,
} from './crossDeviceApprovalProtocol';
import type { CrossDeviceApprovalRow, CrossDeviceApprovalState, CrossDeviceApprovalStore } from './crossDeviceApprovalStore';
import { verifyScreenWorkroomSignature } from './screenWorkroomDirectProtocol';
import { workroomPeerApprovalFingerprint, workroomPeerApprovalSignature, workroomPeerApprovalUuid } from './workroomPeerApprovalProtocol';

/**
 * 결재 핵심 (docs/plans/cross-device-mobile-approval-2026-12-11.md B-4 P1, 2026-12-11). Ties the protocol, the ledger,
 * the risk tier and the rate limits together. It decides and records only: nothing here starts a worker, opens a
 * thread or runs an executor. The later steps call `request` before they would start (P2 착수) or run an irreversible
 * step (P5), and `consume` exactly once right before the effect; the phone channel calls `inbox`/`decide`/`stop` (P3).
 */
export interface CrossDeviceApprover {
  /** SHA-256 hex of `publicKey`. */
  fingerprint: string;
  /** The phone's community biometric key (X9.63, 65 bytes), enrolled at this Mac's own screen. */
  publicKey: Uint8Array;
  /** Bumped by this Mac when the enrollment changes; a challenge under an older revision is superseded. */
  grantRevision: number;
  /** The phone the enrollment belongs to: only that phone sees and decides its challenges. */
  mobileDeviceId: string;
  mobileEnrollmentId: string;
}
/** The calling phone as its verified community authorization says (never the request body). */
export interface CrossDeviceApprovalMobile { deviceId: string; enrollmentId: string; biometricPublicKey: Uint8Array }
export interface CrossDeviceApprovalRequest {
  approvalId: string;
  taskId: string;
  originDeviceId: string;
  rootKind: CrossDeviceApprovalRoot;
  kind: CrossDeviceApprovalKind;
  action: CrossDeviceApprovalAction;
  projectLabel: string;
  summary: string;
  factsDigest: string;
  /** For `action: 'command'`: the exact text the person would approve, with what the caller knows of its source. */
  command?: { text: string } & ApprovalCommandSource;
}
export type CrossDeviceApprovalRequestResult =
  | { state: 'not-required'; tier: 'T0' | 'T1'; reason: ApprovalTierReason }
  | { state: CrossDeviceApprovalState; approvalId: string; channel: 'phone' | 'device'; tier: Exclude<ApprovalTier, 'T0'>; reason: ApprovalTierReason; expiresAt: number; approvers: number }
  | { state: 'auto-denied'; code: 'APPROVAL_DENIED_BEFORE' }
  | { state: 'refused'; code: string };
export type CrossDeviceApprovalInboxEntry =
  | { card: 'approve'; approvalId: string; nonce: string; challenge: CrossDeviceApprovalChallenge; signature: string }
  | { card: 'on-device'; approvalId: string; taskId: string; projectLabel: string; summary: string; tier: Exclude<ApprovalTier, 'T0'>; reason: ApprovalTierReason; expiresAt: number }
  | { card: 'result'; approvalId: string; taskId: string; projectLabel: string; summary: string; state: CrossDeviceApprovalState; decidedHere: boolean | null; at: number };
export interface CrossDeviceApprovalReceipt { approvalId: string; state: CrossDeviceApprovalState; outcome: 'decided' | 'already' | 'closed' | 'superseded'; taskStopped: boolean }

export class CrossDeviceApprovalError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'CrossDeviceApprovalError'; }
}
const fail = (code: string): never => { throw new CrossDeviceApprovalError(code); };
const sha256 = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const sameBytes = (first: Uint8Array, second: Uint8Array) => first.length === second.length && first.every((byte, index) => byte === second[index]);
const RESULT_WINDOW_MS = 24 * 60 * 60_000;
const INBOX_LIMITS = { approve: 6, onDevice: 4, result: 6, bytes: 14_000 } as const;

export interface CrossDeviceApprovalHostOptions {
  store: CrossDeviceApprovalStore;
  /** This Mac's community device ID; the phone names it from its own device list. */
  executorDeviceId: string;
  /** This Mac's explicit approver enrollments (each made at this Mac's screen). Read fresh on every decision. */
  approvers(): Promise<readonly CrossDeviceApprover[]>;
  /**
   * Signs with the key the phones pinned for this Mac: its issuer-certified community `controlKey` (2026-12-11). The structured
   * challenge goes along so the signer (the Control app) rebuilds the exact bytes itself instead of signing whatever it is given.
   */
  signChallenge(bytes: Uint8Array, challenge: CrossDeviceApprovalChallenge): Promise<string>;
  wallClock?: () => number;
  nonce?: () => string;
  bootId?: string;
}

export class CrossDeviceApprovalHost {
  readonly bootId: string;
  private readonly wallClock: () => number;
  private readonly nonce: () => string;
  private ready: Promise<unknown> | null = null;

  constructor(readonly hostId: string, private readonly options: CrossDeviceApprovalHostOptions) {
    this.bootId = options.bootId ?? randomUUID();
    if (!workroomPeerApprovalUuid(hostId) || !workroomPeerApprovalUuid(this.bootId) || hostId === this.bootId ||
        !workroomPeerApprovalUuid(options.executorDeviceId)) throw new TypeError('Invalid cross-device approval host identity.');
    this.wallClock = options.wallClock ?? Date.now;
    this.nonce = options.nonce ?? (() => randomBytes(32).toString('hex'));
  }

  /** Runs once per process before anything else: earlier boots' pending → expired, approved → unknown. */
  start(): Promise<unknown> {
    this.ready ??= this.options.store.recover(this.bootId).catch(error => { this.ready = null; throw error; });
    return this.ready;
  }

  private async approvers(): Promise<CrossDeviceApprover[]> {
    try {
      return (await this.options.approvers()).filter(a => workroomPeerApprovalFingerprint(a.fingerprint) && a.publicKey?.byteLength === 65 &&
        a.publicKey[0] === 4 && sha256(a.publicKey) === a.fingerprint && Number.isSafeInteger(a.grantRevision) && a.grantRevision >= 1 &&
        workroomPeerApprovalUuid(a.mobileDeviceId) && workroomPeerApprovalUuid(a.mobileEnrollmentId));
    } catch {
      return [];
    }
  }

  private async mine(mobile: CrossDeviceApprovalMobile): Promise<{ all: CrossDeviceApprover[]; mine: CrossDeviceApprover[] }> {
    const all = await this.approvers();
    return { all, mine: all.filter(a => a.mobileDeviceId === mobile.deviceId && a.mobileEnrollmentId === mobile.enrollmentId &&
      sameBytes(a.publicKey, mobile.biometricPublicKey)) };
  }

  async request(input: CrossDeviceApprovalRequest): Promise<CrossDeviceApprovalRequestResult> {
    await this.start();
    const r = input;
    if (!r || !workroomPeerApprovalUuid(r.approvalId) || !workroomPeerApprovalUuid(r.taskId) || !workroomPeerApprovalFingerprint(r.factsDigest) ||
        !(workroomPeerApprovalUuid(r.originDeviceId) || workroomPeerApprovalFingerprint(r.originDeviceId)) ||
        r.originDeviceId === this.options.executorDeviceId || (r.rootKind !== 'human' && r.rootKind !== 'agent') ||
        !CROSS_DEVICE_APPROVAL_ACTIONS.includes(r.action) || (r.kind === 'start') !== (r.action === 'start') ||
        (r.kind !== 'start' && r.kind !== 'action') || typeof r.projectLabel !== 'string' || typeof r.summary !== 'string' ||
        (r.action === 'command') !== (typeof r.command?.text === 'string')) return { state: 'refused', code: 'APPROVAL_REQUEST_INVALID' };
    const project = crossDeviceApprovalDisplayText(r.projectLabel, 120);
    const summary = crossDeviceApprovalDisplayText(r.action === 'command' ? r.command!.text : r.summary);
    let { tier, reason } = approvalTierForAction(r.action, r.command?.text, r.command);
    if (tier === 'T0' || tier === 'T1' && r.kind === 'action') return { state: 'not-required', tier, reason };
    // An irreversible step the phone could only show in part is decided at that Mac.
    if (tier === 'T2' && summary.truncated) ({ tier, reason } = { tier: 'T3', reason: 'truncated' });
    const createdAt = this.wallClock();
    const expiresAt = createdAt + CROSS_DEVICE_APPROVAL_TTL_MS[tier === 'T1' ? 'T1' : 'T2'];
    const display = { kind: r.kind, tier, action: r.action, rootKind: r.rootKind, projectLabel: project.text, summary: summary.text, reason };
    const originKey = sha256('agentstoz-cross-device-approval-origin\0' + r.originDeviceId);
    const requestDigest = sha256(JSON.stringify([r.approvalId, r.taskId, originKey, r.factsDigest, display]));
    const approvers = approvalPhoneApprovable(tier, r.rootKind) ? await this.approvers() : [];
    const base = {
      approvalId: r.approvalId, taskId: r.taskId, originKey, factsDigest: r.factsDigest, state: 'pending' as const, bootId: this.bootId,
      createdAt, expiresAt, display, requestDigest, decision: null, deniedByPerson: false,
    };
    const rows: CrossDeviceApprovalRow[] = [];
    for (const approver of approvers) {
      const challenge = parseCrossDeviceApprovalChallenge({
        hostId: this.hostId, hostBootId: this.bootId, approvalId: r.approvalId, nonce: this.nonce(), taskId: r.taskId,
        originDeviceId: r.originDeviceId, executorDeviceId: this.options.executorDeviceId, rootKind: r.rootKind, kind: r.kind,
        tier, action: r.action, projectLabel: project.text, summary: summary.text, factsDigest: r.factsDigest,
        approverKeyFingerprint: approver.fingerprint, grantRevision: approver.grantRevision, issuedAt: createdAt, expiresAt,
      });
      if (!challenge || rows.some(row => row.nonce === challenge.nonce)) return { state: 'refused', code: 'APPROVAL_REQUEST_INVALID' };
      let signature: string;
      try { signature = await this.options.signChallenge(crossDeviceApprovalChallengeBytes(challenge), challenge); } catch { signature = ''; }
      if (!workroomPeerApprovalSignature(signature)) return { state: 'refused', code: 'APPROVAL_SIGNING_FAILED' };
      rows.push({ ...base, nonce: challenge.nonce, channel: 'phone', approverKeyFingerprint: approver.fingerprint,
        grantRevision: approver.grantRevision, challenge, hostSignature: signature });
    }
    // No phone may approve it (T3, an AI-rooted irreversible step, or no enrolled phone): one row this Mac shows.
    if (!rows.length) rows.push({ ...base, nonce: this.nonce(), channel: 'device', approverKeyFingerprint: null, grantRevision: null, challenge: null, hostSignature: null });
    const admitted = await this.options.store.admit(rows);
    if (admitted.outcome === 'conflict') return { state: 'refused', code: 'APPROVAL_ID_CONFLICT' };
    if (admitted.outcome === 'rate') return admitted.verdict.verdict === 'auto-deny'
      ? { state: 'auto-denied', code: admitted.verdict.code } : { state: 'refused', code: admitted.verdict.code };
    return this.summary(admitted.rows);
  }

  private summary(group: CrossDeviceApprovalRow[]): CrossDeviceApprovalRequestResult {
    const first = group[0]!;
    return {
      state: groupState(group), approvalId: first.approvalId, channel: first.channel, tier: first.display.tier, reason: first.display.reason,
      expiresAt: first.expiresAt, approvers: group.filter(row => row.channel === 'phone').length,
    };
  }

  async status(approvalId: string): Promise<CrossDeviceApprovalRequestResult | null> {
    await this.start();
    const group = await this.options.store.group(approvalId);
    return group.length ? this.summary(group) : null;
  }

  async inbox(mobile: CrossDeviceApprovalMobile): Promise<{ registered: boolean; approvals: CrossDeviceApprovalInboxEntry[] }> {
    await this.start();
    const { all, mine } = await this.mine(mobile);
    if (!mine.length) return { registered: false, approvals: [] };
    await this.options.store.supersedeApprovers(new Map(all.map(a => [a.fingerprint, a.grantRevision])));
    const fingerprints = new Set(mine.map(a => a.fingerprint));
    const rows = (await this.options.store.recent(RESULT_WINDOW_MS)).sort((a, b) => b.createdAt - a.createdAt);
    const groups = new Map<string, CrossDeviceApprovalRow[]>();
    for (const row of rows) groups.set(row.approvalId, [...groups.get(row.approvalId) ?? [], row]);
    const approve: CrossDeviceApprovalInboxEntry[] = [], onDevice: CrossDeviceApprovalInboxEntry[] = [], result: CrossDeviceApprovalInboxEntry[] = [];
    for (const group of groups.values()) {
      const first = group[0]!, own = group.find(row => row.approverKeyFingerprint && fingerprints.has(row.approverKeyFingerprint));
      if (first.channel === 'phone' && !own) continue;
      const state = groupState(group);
      if (own?.state === 'pending' && own.challenge && own.hostSignature) {
        if (approve.length < INBOX_LIMITS.approve) approve.push({ card: 'approve', approvalId: own.approvalId, nonce: own.nonce, challenge: own.challenge, signature: own.hostSignature });
      } else if (first.channel === 'device' && first.state === 'pending') {
        if (onDevice.length < INBOX_LIMITS.onDevice) onDevice.push({ card: 'on-device', approvalId: first.approvalId, taskId: first.taskId,
          projectLabel: first.display.projectLabel, summary: first.display.summary, tier: first.display.tier, reason: first.display.reason, expiresAt: first.expiresAt });
      } else if (result.length < INBOX_LIMITS.result) {
        const decided = group.find(row => row.decision);
        result.push({ card: 'result', approvalId: first.approvalId, taskId: first.taskId, projectLabel: first.display.projectLabel,
          summary: first.display.summary, state, at: decided?.decision?.at ?? first.createdAt,
          decidedHere: decided ? !!decided.approverKeyFingerprint && fingerprints.has(decided.approverKeyFingerprint) : null });
      }
    }
    const approvals = [...approve, ...onDevice, ...result];
    while (approvals.length && Buffer.byteLength(JSON.stringify(approvals)) > INBOX_LIMITS.bytes) approvals.pop();
    return { registered: true, approvals };
  }

  /** The phone's Face ID decision: only the enrolled key of the phone that asks, over this exact challenge and word. */
  async decide(mobile: CrossDeviceApprovalMobile, raw: unknown, operationId: string | null): Promise<CrossDeviceApprovalReceipt> {
    await this.start();
    const decision = parseCrossDeviceApprovalDecision(raw) ?? fail('APPROVAL_DECISION_INVALID');
    const row = (await this.options.store.group(decision.approvalId)).find(entry => entry.nonce === decision.nonce) ?? fail('APPROVAL_NOT_FOUND');
    if (row.channel !== 'phone' || !row.challenge || !row.approverKeyFingerprint) fail('APPROVAL_ON_DEVICE_ONLY');
    const { all, mine } = await this.mine(mobile);
    const enrolled = all.find(a => a.fingerprint === row.approverKeyFingerprint);
    const approver = mine.find(a => a.fingerprint === row.approverKeyFingerprint) ?? fail('APPROVAL_APPROVER_NOT_REGISTERED');
    if (enrolled !== approver || approver.grantRevision !== row.grantRevision) {
      await this.options.store.supersedeApprovers(new Map(all.map(a => [a.fingerprint, a.grantRevision])));
      return { approvalId: row.approvalId, state: 'superseded', outcome: 'superseded', taskStopped: await this.options.store.taskStopped(row.taskId) };
    }
    if (!await verifyScreenWorkroomSignature(approver.publicKey, crossDeviceApprovalDecisionBytes(row.challenge!, decision.decision), decision.signature))
      fail('APPROVAL_SIGNATURE_INVALID');
    const settled = await this.options.store.decide(decision.nonce, decision.decision, decision.signature, operationId, this.bootId);
    if (settled.outcome === 'missing') return fail('APPROVAL_NOT_FOUND');
    if (settled.outcome === 'closed') return { approvalId: row.approvalId, state: settled.row.state, outcome: 'closed', taskStopped: await this.options.store.taskStopped(row.taskId) };
    return { approvalId: row.approvalId, state: settled.row.state, outcome: settled.outcome, taskStopped: settled.taskStopped };
  }

  /**
   * The one place an approval is spent, right before the effect it names. The executor passes the digest of the
   * arguments it is about to run; anything else than what the owner saw (or an enrollment that changed) is superseded.
   */
  async consume(approvalId: string, factsDigest: string) {
    await this.start();
    if (!workroomPeerApprovalUuid(approvalId) || !workroomPeerApprovalFingerprint(factsDigest)) return { outcome: 'not-approved' as const, state: 'missing' as const };
    const revisions = new Map((await this.approvers()).map(a => [a.fingerprint, a.grantRevision]));
    return this.options.store.consume(approvalId, factsDigest, this.bootId, fingerprint => revisions.get(fingerprint) ?? null);
  }

  async cancel(approvalId: string): Promise<void> { await this.start(); await this.options.store.cancel(approvalId); }
  async supersedeFacts(taskId: string, factsDigest: string): Promise<number> { await this.start(); return this.options.store.supersedeFacts(taskId, factsDigest); }
  async taskStopped(taskId: string): Promise<boolean> { await this.start(); return this.options.store.taskStopped(taskId); }

  /**
   * 「작업 멈추기」 from an enrolled phone, for a task that phone can see. It records the stop and closes the task's open
   * approvals; the task's own runner (P2) reads `taskStopped` before any further step.
   */
  async stop(mobile: CrossDeviceApprovalMobile, taskId: string, operationId: string | null): Promise<{ taskId: string; stopped: true; fresh: boolean }> {
    await this.start();
    if (!workroomPeerApprovalUuid(taskId)) fail('APPROVAL_TASK_INVALID');
    const { mine } = await this.mine(mobile);
    if (!mine.length) fail('APPROVAL_APPROVER_NOT_REGISTERED');
    const fingerprints = new Set(mine.map(a => a.fingerprint));
    const visible = (await this.options.store.recent(RESULT_WINDOW_MS)).some(row => row.taskId === taskId &&
      (row.channel === 'device' || !!row.approverKeyFingerprint && fingerprints.has(row.approverKeyFingerprint)));
    if (!visible) fail('APPROVAL_TASK_NOT_FOUND');
    const { fresh } = await this.options.store.stopTask(taskId, 'phone', operationId);
    return { taskId, stopped: true, fresh };
  }

  /** The stored result of a phone operation, for the channel's receipt lookup. Missing is not proof it did not run. */
  async receipt(operationId: string): Promise<unknown | null> {
    await this.start();
    const stop = await this.options.store.stopOperation(operationId);
    if (stop) return { taskId: stop.taskId, stopped: true };
    const row = (await this.options.store.recent(RESULT_WINDOW_MS)).find(entry => entry.decision?.operationId === operationId);
    return row ? { approvalId: row.approvalId, state: row.state, outcome: 'already', taskStopped: await this.options.store.taskStopped(row.taskId) } : null;
  }
}

function groupState(group: readonly CrossDeviceApprovalRow[]): CrossDeviceApprovalState {
  const states = group.map(row => row.state);
  return (['consumed', 'approved', 'denied', 'unknown', 'pending', 'superseded', 'expired', 'cancelled'] as const).find(state => states.includes(state)) ?? group[0]!.state;
}
