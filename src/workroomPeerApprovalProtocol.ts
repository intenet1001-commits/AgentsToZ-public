import { screenWorkroomLengthPrefixed } from './screenWorkroomDirectProtocol';

export const WORKROOM_PEER_APPROVAL_TTL_MS = 90_000;

const challengeDomain = 'AgentsToZ Workroom peer reauth challenge v1';
const approvalDomain = 'AgentsToZ Workroom peer reauth approval v1';
const agentChallengeDomain = 'AgentsToZ agent mobile confirmation challenge v1';
const agentApprovalDomain = 'AgentsToZ agent mobile confirmation approval v1';
export const AGENT_MOBILE_CONFIRMATION = 'agent-mobile-confirmation' as const;
/**
 * Opening a Screen-registered Workroom on another device's approval (2026-12-17, docs/claude/screen-workroom.md). The
 * challenge's fields then mean: `controllerSessionId` = the Mac's Screen Workroom hostId, `requesterDeviceId` = the requesting
 * phone's Screen device fingerprint, `requesterKeyFingerprint` = SHA-256 of its possession key, `workroomSessionId` = the open
 * id (`screenWorkroomPeerOpenId`: Mac run, transcript, mode and session), `grantRevision` = the permission revision.
 */
export const SCREEN_WORKROOM_PEER_OPEN = 'screen-workroom-open' as const;
const screenChallengeDomain = 'AgentsToZ Screen workroom open via peer v1';
const screenApprovalDomain = 'AgentsToZ Screen workroom open via peer approval v1';
const SCREEN_LABEL_PREFIX = '화면 등록 워크룸 열기 · ';
export type WorkroomPeerApprovalPurpose = typeof AGENT_MOBILE_CONFIRMATION | typeof SCREEN_WORKROOM_PEER_OPEN;
/** Every purpose this build knows; a signed row with any other purpose is skipped by inbox readers (forward compatible). */
export const WORKROOM_PEER_APPROVAL_PURPOSES: readonly WorkroomPeerApprovalPurpose[] = [AGENT_MOBILE_CONFIRMATION, SCREEN_WORKROOM_PEER_OPEN];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;
const invalidLabel = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u;
const encoder = new TextEncoder();

export interface WorkroomPeerApprovalBinding {
  controllerSessionId: string;
  requesterDeviceId: string;
  requesterKeyFingerprint: string;
  workroomSessionId: string;
  approverKeyFingerprint: string;
  grantRevision: number;
  purpose?: WorkroomPeerApprovalPurpose;
}

export interface WorkroomPeerApprovalChallenge extends WorkroomPeerApprovalBinding {
  hostId: string;
  hostBootId: string;
  requestId: string;
  nonce: string;
  workroomLabel: string;
  issuedAt: number;
  expiresAt: number;
}

export interface SignedWorkroomPeerApprovalChallenge {
  challenge: WorkroomPeerApprovalChallenge;
  signature: string;
}

const approvalStates = ['pending', 'approved', 'consumed', 'cancelled', 'expired', 'revoked'] as const;
export type WorkroomPeerApprovalState = typeof approvalStates[number];
export type WorkroomPeerApprovalReceipt = { requestId: string; nonce: string; state: WorkroomPeerApprovalState };

export function workroomPeerApprovalSignature(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{85}[AQgw]$/.test(value);
}

const bindingFields = [
  'controllerSessionId', 'requesterDeviceId', 'requesterKeyFingerprint', 'workroomSessionId', 'approverKeyFingerprint', 'grantRevision',
] as const satisfies ReadonlyArray<keyof WorkroomPeerApprovalBinding>;
const challengeFields = [
  ...bindingFields, 'hostId', 'hostBootId', 'requestId', 'nonce', 'workroomLabel', 'issuedAt', 'expiresAt',
] as const satisfies ReadonlyArray<keyof WorkroomPeerApprovalChallenge>;

export function workroomPeerApprovalUuid(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}

export function workroomPeerApprovalFingerprint(value: unknown): value is string {
  return typeof value === 'string' && digest.test(value);
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, fields: readonly string[]): boolean {
  return Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
}

function exactPurpose(value: Record<string, unknown>, fields: readonly string[]): boolean {
  return Object.hasOwn(value, 'purpose')
    ? (value.purpose === AGENT_MOBILE_CONFIRMATION || value.purpose === SCREEN_WORKROOM_PEER_OPEN) && exact(value, [...fields, 'purpose'])
    : exact(value, fields);
}

function validBinding(value: Record<string, unknown>): boolean {
  // A Screen open names the requesting phone by its Screen device fingerprint only (never an internet controller id).
  if (value.purpose === SCREEN_WORKROOM_PEER_OPEN && !workroomPeerApprovalFingerprint(value.requesterDeviceId)) return false;
  return workroomPeerApprovalUuid(value.controllerSessionId) &&
    (workroomPeerApprovalUuid(value.requesterDeviceId) || workroomPeerApprovalFingerprint(value.requesterDeviceId)) &&
    workroomPeerApprovalFingerprint(value.requesterKeyFingerprint) &&
    workroomPeerApprovalUuid(value.workroomSessionId) &&
    workroomPeerApprovalFingerprint(value.approverKeyFingerprint) &&
    typeof value.grantRevision === 'number' && Number.isSafeInteger(value.grantRevision) && value.grantRevision >= 1;
}

export function parseWorkroomPeerApprovalBinding(value: unknown): WorkroomPeerApprovalBinding | null {
  const fields = record(value);
  if (!fields || !exactPurpose(fields, bindingFields) || !validBinding(fields)) return null;
  return { ...fields } as unknown as WorkroomPeerApprovalBinding;
}

export function parseWorkroomPeerApprovalChallenge(value: unknown): WorkroomPeerApprovalChallenge | null {
  const fields = record(value);
  if (!fields || !exactPurpose(fields, challengeFields) || !validBinding(fields)) return null;
  const { hostId, hostBootId, requestId, nonce, workroomLabel, issuedAt, expiresAt } = fields;
  if (!workroomPeerApprovalUuid(hostId) || !workroomPeerApprovalUuid(hostBootId) || !workroomPeerApprovalUuid(requestId) ||
      !workroomPeerApprovalFingerprint(nonce) || typeof workroomLabel !== 'string' ||
      !workroomLabel || workroomLabel.trim() !== workroomLabel || workroomLabel.normalize('NFC') !== workroomLabel ||
      encoder.encode(workroomLabel).length > 240 || invalidLabel.test(workroomLabel) ||
      typeof issuedAt !== 'number' || !Number.isSafeInteger(issuedAt) || issuedAt <= 0 ||
      typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt - issuedAt !== WORKROOM_PEER_APPROVAL_TTL_MS) return null;
  if (fields.purpose === AGENT_MOBILE_CONFIRMATION &&
      workroomLabel !== agentMobileConfirmationLabel(fields.workroomSessionId as string)) return null;
  if (fields.purpose === SCREEN_WORKROOM_PEER_OPEN && !workroomLabel.startsWith(SCREEN_LABEL_PREFIX)) return null;
  return { ...fields } as unknown as WorkroomPeerApprovalChallenge;
}

export function parseSignedWorkroomPeerApprovalChallenge(value: unknown): SignedWorkroomPeerApprovalChallenge | null {
  const fields = record(value);
  if (!fields || !exact(fields, ['challenge', 'signature']) || !workroomPeerApprovalSignature(fields.signature)) return null;
  const challenge = parseWorkroomPeerApprovalChallenge(fields.challenge);
  return challenge ? { challenge, signature: fields.signature } : null;
}

export function parseWorkroomPeerApprovalReceipt(value: unknown): WorkroomPeerApprovalReceipt | null {
  const fields = record(value);
  if (!fields || !exact(fields, ['requestId', 'nonce', 'state']) || !workroomPeerApprovalUuid(fields.requestId) ||
      !workroomPeerApprovalFingerprint(fields.nonce) ||
      !approvalStates.includes(fields.state as WorkroomPeerApprovalState)) return null;
  return { requestId: fields.requestId, nonce: fields.nonce, state: fields.state as WorkroomPeerApprovalState };
}

/** What the approver reads for a Screen open: the requesting device's name as the Mac's Screen registration records it. */
export function screenWorkroomPeerOpenLabel(deviceName: string): string {
  const name = Array.from(deviceName.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/gu, '').normalize('NFC').trim()).slice(0, 40).join('').trim();
  return SCREEN_LABEL_PREFIX + (name || '등록한 기기');
}

export function agentMobileConfirmationLabel(operationId: string): string {
  return `에이전트 작업 확인 · ${operationId.slice(0, 8)}`;
}

export function workroomPeerChallengeBytes(value: WorkroomPeerApprovalChallenge): Uint8Array {
  const fields = parseWorkroomPeerApprovalChallenge(value);
  if (!fields) throw new TypeError('Invalid Workroom peer approval challenge.');
  return screenWorkroomLengthPrefixed([
    fields.purpose === AGENT_MOBILE_CONFIRMATION ? agentChallengeDomain
      : fields.purpose === SCREEN_WORKROOM_PEER_OPEN ? screenChallengeDomain : challengeDomain, fields.hostId, fields.hostBootId, fields.requestId, fields.nonce,
    fields.controllerSessionId, fields.requesterDeviceId, fields.requesterKeyFingerprint, fields.workroomSessionId,
    fields.approverKeyFingerprint, String(fields.grantRevision), fields.workroomLabel, String(fields.issuedAt), String(fields.expiresAt),
  ].map(part => encoder.encode(part)));
}

export function workroomPeerApprovalBytes(value: WorkroomPeerApprovalChallenge): Uint8Array {
  const domain = value.purpose === AGENT_MOBILE_CONFIRMATION ? agentApprovalDomain
    : value.purpose === SCREEN_WORKROOM_PEER_OPEN ? screenApprovalDomain : approvalDomain;
  return screenWorkroomLengthPrefixed([encoder.encode(domain), workroomPeerChallengeBytes(value)]);
}
