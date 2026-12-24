import { screenWorkroomLengthPrefixed } from './screenWorkroomDirectProtocol';
import { workroomPeerApprovalFingerprint, workroomPeerApprovalSignature, workroomPeerApprovalUuid } from './workroomPeerApprovalProtocol';

/**
 * 기기 간 결재 (docs/plans/cross-device-mobile-approval-2026-12-11.md B-3·B-4 P1). Another device's task asks this Mac's
 * owner once to start (`start`, 착수) or once per irreversible step (`action`, J). The bytes are generalized from the
 * Workroom peer approval (length-prefixed fields, label rules) under their own domains, so a peer-approval or an
 * agent mobile-confirmation signature can never stand for a decision here, and an approval can never stand for a denial.
 */
export const CROSS_DEVICE_APPROVAL_CHALLENGE_DOMAIN = 'AgentsToZ cross-device approval challenge v1';
export const CROSS_DEVICE_APPROVAL_DECISION_DOMAIN = 'AgentsToZ cross-device approval decision v1';
/** 기본 만료 10분, 되돌릴 수 없는 일 30분 (design A 「휴대폰이 꺼져 있거나」). Expiry is never an approval. */
export const CROSS_DEVICE_APPROVAL_TTL_MS = { T1: 10 * 60_000, T2: 30 * 60_000 } as const;
export const CROSS_DEVICE_APPROVAL_LABEL_MAX_BYTES = 240;

export const CROSS_DEVICE_APPROVAL_ACTIONS = [
  'start', 'git-push', 'merge', 'deploy', 'delete', 'account', 'create-project', 'ops-memory', 'redelegate', 'command',
] as const;
export type CrossDeviceApprovalAction = typeof CROSS_DEVICE_APPROVAL_ACTIONS[number];
export type CrossDeviceApprovalKind = 'start' | 'action';
/** Phone-approvable tiers only. T0 needs no approval and T3 is 「그 기기에서」 (src/approvalRiskTier.ts). */
export type CrossDeviceApprovalPhoneTier = 'T1' | 'T2';
export type CrossDeviceApprovalRoot = 'human' | 'agent';
export type CrossDeviceApprovalDecisionValue = 'approve' | 'deny';

export interface CrossDeviceApprovalChallenge {
  hostId: string;
  hostBootId: string;
  approvalId: string;
  nonce: string;
  /** 업무번호: the receiver's OPS request ID the decision belongs to. */
  taskId: string;
  /** The sender as the receiver's mailbox recorded it (never a name from the request body). */
  originDeviceId: string;
  /** This Mac's community device ID; the phone names it from its own device list. */
  executorDeviceId: string;
  rootKind: CrossDeviceApprovalRoot;
  kind: CrossDeviceApprovalKind;
  tier: CrossDeviceApprovalPhoneTier;
  action: CrossDeviceApprovalAction;
  /** Device-computed facts only (project registry label, remote/branch/commit count). Never AI or sender prose. */
  projectLabel: string;
  summary: string;
  /** SHA-256 of the canonical action arguments the executor will run once. */
  factsDigest: string;
  approverKeyFingerprint: string;
  grantRevision: number;
  issuedAt: number;
  expiresAt: number;
}
export interface SignedCrossDeviceApprovalChallenge { challenge: CrossDeviceApprovalChallenge; signature: string }
export interface CrossDeviceApprovalDecision { approvalId: string; nonce: string; decision: CrossDeviceApprovalDecisionValue; signature: string }

const invalidLabel = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u;
const encoder = new TextEncoder();
const challengeFields = [
  'hostId', 'hostBootId', 'approvalId', 'nonce', 'taskId', 'originDeviceId', 'executorDeviceId', 'rootKind', 'kind', 'tier',
  'action', 'projectLabel', 'summary', 'factsDigest', 'approverKeyFingerprint', 'grantRevision', 'issuedAt', 'expiresAt',
] as const satisfies ReadonlyArray<keyof CrossDeviceApprovalChallenge>;

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null ? value as Record<string, unknown> : null;
}
function exact(value: Record<string, unknown>, fields: readonly string[]): boolean {
  return Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
}
const time = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** The F14 label rule: no control/format/private/surrogate/line separators, NFC, trimmed, at most 240 UTF-8 bytes. */
export function crossDeviceApprovalLabel(value: unknown): value is string {
  return typeof value === 'string' && !!value && value.trim() === value && value.normalize('NFC') === value &&
    encoder.encode(value).length <= CROSS_DEVICE_APPROVAL_LABEL_MAX_BYTES && !invalidLabel.test(value);
}

/**
 * Turns a device-computed fact (a commit title, a branch name) into a label the parser accepts. A hidden character is
 * replaced with a visible U+FFFD rather than dropped, so a bidi override shows up instead of silently reordering text.
 */
export function crossDeviceApprovalDisplayText(raw: string, maxBytes = CROSS_DEVICE_APPROVAL_LABEL_MAX_BYTES): { text: string; truncated: boolean } {
  const cleaned = raw.normalize('NFC').replace(new RegExp(invalidLabel.source, 'gu'), match => /\s/.test(match) ? ' ' : '�')
    .replace(/\s+/gu, ' ').trim();
  if (encoder.encode(cleaned).length <= maxBytes) return { text: cleaned || '�', truncated: false };
  let out = '';
  for (const point of cleaned) {
    if (encoder.encode(out + point + '…').length > maxBytes) break;
    out += point;
  }
  return { text: out.trimEnd() + '…', truncated: true };
}

export function parseCrossDeviceApprovalChallenge(value: unknown): CrossDeviceApprovalChallenge | null {
  const v = record(value);
  if (!v || !exact(v, challengeFields)) return null;
  if (!['hostId', 'hostBootId', 'approvalId', 'taskId', 'executorDeviceId'].every(key => workroomPeerApprovalUuid(v[key])) ||
      !(workroomPeerApprovalUuid(v.originDeviceId) || workroomPeerApprovalFingerprint(v.originDeviceId)) ||
      v.originDeviceId === v.executorDeviceId || v.hostId === v.hostBootId ||
      !workroomPeerApprovalFingerprint(v.nonce) || !workroomPeerApprovalFingerprint(v.factsDigest) ||
      !workroomPeerApprovalFingerprint(v.approverKeyFingerprint) ||
      typeof v.grantRevision !== 'number' || !Number.isSafeInteger(v.grantRevision) || v.grantRevision < 1 ||
      (v.rootKind !== 'human' && v.rootKind !== 'agent') ||
      !CROSS_DEVICE_APPROVAL_ACTIONS.includes(v.action as CrossDeviceApprovalAction) ||
      !crossDeviceApprovalLabel(v.projectLabel) || !crossDeviceApprovalLabel(v.summary) ||
      !time(v.issuedAt) || !time(v.expiresAt)) return null;
  // 착수 is one routine approval; an irreversible step is always T2 and never a start.
  if (v.kind === 'start' ? v.tier !== 'T1' || v.action !== 'start' : v.kind !== 'action' || v.tier !== 'T2' || v.action === 'start') return null;
  // Design principle 5: a step no person started cannot be approved on the phone (「그 기기에서」만).
  if (v.tier === 'T2' && v.rootKind !== 'human') return null;
  if (v.expiresAt - v.issuedAt !== CROSS_DEVICE_APPROVAL_TTL_MS[v.tier as CrossDeviceApprovalPhoneTier]) return null;
  return { ...v } as unknown as CrossDeviceApprovalChallenge;
}

export function parseSignedCrossDeviceApprovalChallenge(value: unknown): SignedCrossDeviceApprovalChallenge | null {
  const v = record(value);
  if (!v || !exact(v, ['challenge', 'signature']) || !workroomPeerApprovalSignature(v.signature)) return null;
  const challenge = parseCrossDeviceApprovalChallenge(v.challenge);
  return challenge ? { challenge, signature: v.signature } : null;
}

export function parseCrossDeviceApprovalDecision(value: unknown): CrossDeviceApprovalDecision | null {
  const v = record(value);
  if (!v || !exact(v, ['approvalId', 'nonce', 'decision', 'signature']) || !workroomPeerApprovalUuid(v.approvalId) ||
      !workroomPeerApprovalFingerprint(v.nonce) || (v.decision !== 'approve' && v.decision !== 'deny') ||
      !workroomPeerApprovalSignature(v.signature)) return null;
  return { approvalId: v.approvalId, nonce: v.nonce, decision: v.decision, signature: v.signature };
}

/** What the receiver signs so a phone can tell the challenge came from that Mac (its pinned host key). */
export function crossDeviceApprovalChallengeBytes(value: CrossDeviceApprovalChallenge): Uint8Array {
  const c = parseCrossDeviceApprovalChallenge(value);
  if (!c) throw new TypeError('Invalid cross-device approval challenge.');
  return screenWorkroomLengthPrefixed([
    CROSS_DEVICE_APPROVAL_CHALLENGE_DOMAIN, c.hostId, c.hostBootId, c.approvalId, c.nonce, c.taskId, c.originDeviceId,
    c.executorDeviceId, c.rootKind, c.kind, c.tier, c.action, c.projectLabel, c.summary, c.factsDigest,
    c.approverKeyFingerprint, String(c.grantRevision), String(c.issuedAt), String(c.expiresAt),
  ].map(part => encoder.encode(part)));
}

/** What the approver's Face ID key signs. The decision word is inside the signed bytes: an approval is never a denial. */
export function crossDeviceApprovalDecisionBytes(value: CrossDeviceApprovalChallenge, decision: CrossDeviceApprovalDecisionValue): Uint8Array {
  if (decision !== 'approve' && decision !== 'deny') throw new TypeError('Invalid cross-device approval decision.');
  return screenWorkroomLengthPrefixed([
    encoder.encode(CROSS_DEVICE_APPROVAL_DECISION_DOMAIN), encoder.encode(decision), crossDeviceApprovalChallengeBytes(value),
  ]);
}
