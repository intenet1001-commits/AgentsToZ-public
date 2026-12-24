/**
 * 결재자 등록 (docs/plans/cross-device-mobile-approval-2026-12-11.md A 「사장님이 정하실 것」 4, B-4 P3; 2026-12-11).
 *
 * Which phones may decide this Mac's cross-device approvals. Opt-in, per Mac, and added only at this Mac's own screen:
 * - The candidates are the phones in this Mac's issuer-signed community directory (`mobile-agent`): their device ID,
 *   enrollment ID and biometric public key come from the issuer's signature, never from a request body, an AI or a sender.
 * - An addition needs the app's owner proof — HMAC over `cross-device-approver-v1\n<issuedAt>\n<nonce>\n<argsJson>` with the
 *   per-process owner key that only the app process and the sidecar it started hold, signed only after Touch ID or an Apple
 *   Watch (src-tauri/src/cross_device_approver.rs). No MCP tool, phone op, community call or AI route reaches `add`.
 * - Removing is narrowing and is an ordinary management request (as for the Screen Workroom scope).
 *
 * Every addition gets a new `grantRevision` from a counter that never goes back, so an approval asked under an earlier
 * enrollment of the same phone is superseded (src/crossDeviceApprovalStore.ts `supersedeApprovers`).
 * A file this code cannot read is never treated as 「no approver」: `approvers()` throws and the start gate holds the task.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { withPortalFileLockCoordinator } from './portalFileLock';
import { pathEntryExists, readPrivateFileStrict, writePrivateFileAtomically } from './remoteControlHostVault';
import type { CrossDeviceApprover } from './crossDeviceApprovalHost';
import { workroomPeerApprovalFingerprint, workroomPeerApprovalUuid } from './workroomPeerApprovalProtocol';

export const CROSS_DEVICE_APPROVER_PATHS = {
  /** `{}` reads; `{revision, remove}` removes one phone (narrowing, no Touch ID). */
  review: '/api/remote-control/cross-device-approvers',
  /** Only the app's Touch ID command posts here, with the owner proof over exactly `argsJson`. */
  add: '/api/remote-control/cross-device-approvers/add',
} as const;
export const CROSS_DEVICE_APPROVER_MAX = 8;
export const CROSS_DEVICE_APPROVER_PROOF_WINDOW_MS = 60_000;
const ARGS_MAX_BYTES = 600;
const FILE = 'cross-device-approvers.v1.json';

export interface CrossDeviceApproverCandidate {
  deviceId: string;
  enrollmentId: string;
  /** X9.63 uncompressed P-256, 65 bytes: the phone's community biometric key as the issuer signed it. */
  biometricPublicKey: Uint8Array;
  name: string;
}
export interface CrossDeviceApproverEntry { deviceId: string; enrollmentId: string; fingerprint: string; code: string; name: string; grantRevision: number; addedAt: number }
export interface CrossDeviceApproverReview {
  revision: number;
  approvers: CrossDeviceApproverEntry[];
  /** Phones of this Mac's community directory that are not registered yet. */
  candidates: { deviceId: string; enrollmentId: string; fingerprint: string; code: string; name: string }[];
}
export interface CrossDeviceApproverAddArgs { deviceId: string; enrollmentId: string; fingerprint: string; expectedRevision: number }

type Stored = {
  version: 1; revision: number; nextGrant: number;
  approvers: { deviceId: string; enrollmentId: string; publicKey: string; fingerprint: string; grantRevision: number; name: string; addedAt: number }[];
};

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
/** The code both screens show: this Mac's list and the phone's 결재함 (from its own biometric key). */
export function crossDeviceApproverCode(fingerprint: string): string {
  return `${fingerprint.slice(0, 4)}-${fingerprint.slice(4, 8)}`.toUpperCase();
}
const displayName = (name: string) => Array.from(name.replace(/[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}]/gu, '').trim()).slice(0, 60).join('') || '휴대폰';
function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function exact(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function point(raw: unknown): Uint8Array | null {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{87}$/.test(raw)) return null;
  const bytes = new Uint8Array(Buffer.from(raw, 'base64url'));
  return bytes.length === 65 && bytes[0] === 4 ? bytes : null;
}
const time = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** The exact add arguments the Touch ID command signs, in its order. Anything else is refused. */
export function parseCrossDeviceApproverAddArgs(argsJson: unknown): CrossDeviceApproverAddArgs {
  if (typeof argsJson !== 'string' || Buffer.byteLength(argsJson) > ARGS_MAX_BYTES) throw Error('CROSS_DEVICE_APPROVER_ARGS');
  let value: unknown;
  try { value = JSON.parse(argsJson); } catch { throw Error('CROSS_DEVICE_APPROVER_ARGS'); }
  const v = record(value);
  if (!v || !exact(v, ['deviceId', 'enrollmentId', 'fingerprint', 'expectedRevision']) || !workroomPeerApprovalUuid(v.deviceId) ||
      !workroomPeerApprovalUuid(v.enrollmentId) || !workroomPeerApprovalFingerprint(v.fingerprint) ||
      typeof v.expectedRevision !== 'number' || !Number.isSafeInteger(v.expectedRevision) || v.expectedRevision < 0) throw Error('CROSS_DEVICE_APPROVER_ARGS');
  const args = { deviceId: v.deviceId, enrollmentId: v.enrollmentId, fingerprint: v.fingerprint, expectedRevision: v.expectedRevision };
  if (JSON.stringify(args) !== argsJson) throw Error('CROSS_DEVICE_APPROVER_ARGS');
  return args;
}

export function crossDeviceApproverProof(key: Buffer, issuedAt: number, nonce: string, argsJson: string): string {
  return createHmac('sha256', key).update(`cross-device-approver-v1\n${issuedAt}\n${nonce}\n${argsJson}`, 'utf8').digest('hex');
}
export const CROSS_DEVICE_APPROVER_OWNER_REQUIRED_TEXT = '결재할 휴대폰은 이 Mac의 AgentsToZ 앱 화면에서 Touch ID로 확인한 뒤에만 등록할 수 있습니다.';
export class CrossDeviceApproverProofError extends Error {
  constructor(readonly code: 'CROSS_DEVICE_APPROVER_OWNER_REQUIRED' | 'CROSS_DEVICE_APPROVER_OWNER_EXPIRED', message: string) { super(message); }
}
/** The sidecar's half of the owner proof. Fresh within a minute, each nonce once, compared in constant time. */
export class CrossDeviceApproverProofVerifier {
  readonly #used = new Map<string, number>();
  constructor(private readonly key: Buffer | null, private readonly now: () => number = Date.now) {}
  get available(): boolean { return this.key !== null; }
  verify(body: Record<string, unknown>): CrossDeviceApproverAddArgs {
    const refuse = () => new CrossDeviceApproverProofError('CROSS_DEVICE_APPROVER_OWNER_REQUIRED', CROSS_DEVICE_APPROVER_OWNER_REQUIRED_TEXT);
    if (!this.key) throw refuse();
    const { argsJson, issuedAt, nonce, proof } = body;
    if (typeof argsJson !== 'string' || Buffer.byteLength(argsJson) > ARGS_MAX_BYTES || typeof issuedAt !== 'number' || !Number.isSafeInteger(issuedAt) ||
        typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce) || typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof)) throw refuse();
    if (!timingSafeEqual(Buffer.from(crossDeviceApproverProof(this.key, issuedAt, nonce, argsJson), 'hex'), Buffer.from(proof, 'hex'))) throw refuse();
    const now = this.now();
    if (Math.abs(now - issuedAt) > CROSS_DEVICE_APPROVER_PROOF_WINDOW_MS) {
      throw new CrossDeviceApproverProofError('CROSS_DEVICE_APPROVER_OWNER_EXPIRED', 'Touch ID 확인이 오래되어 등록하지 않았습니다. 다시 등록해 주세요.');
    }
    for (const [used, at] of this.#used) if (now - at > 2 * CROSS_DEVICE_APPROVER_PROOF_WINDOW_MS) this.#used.delete(used);
    if (this.#used.has(nonce)) throw refuse();
    let args: CrossDeviceApproverAddArgs;
    try { args = parseCrossDeviceApproverAddArgs(argsJson); } catch { throw refuse(); }
    this.#used.set(nonce, now);
    return args;
  }
}

export class CrossDeviceApproverRegistry {
  private readonly file: string;
  constructor(private readonly directory: string, private readonly now: () => number = Date.now) {
    this.file = join(directory, FILE);
  }

  private load(): Stored {
    const bytes = readPrivateFileStrict(this.file);
    if (bytes === null && !pathEntryExists(this.file)) return { version: 1, revision: 0, nextGrant: 1, approvers: [] };
    if (!bytes || Buffer.byteLength(bytes) > 16_000) throw Error('CROSS_DEVICE_APPROVER_STORE');
    let value: unknown;
    try { value = JSON.parse(bytes); } catch { throw Error('CROSS_DEVICE_APPROVER_STORE'); }
    const v = record(value);
    if (!v || !exact(v, ['version', 'revision', 'nextGrant', 'approvers']) || v.version !== 1 || !Number.isSafeInteger(v.revision) || (v.revision as number) < 0 ||
        !Number.isSafeInteger(v.nextGrant) || (v.nextGrant as number) < 1 || !Array.isArray(v.approvers) || v.approvers.length > CROSS_DEVICE_APPROVER_MAX) throw Error('CROSS_DEVICE_APPROVER_STORE');
    const approvers: Stored['approvers'] = [];
    for (const raw of v.approvers) {
      const a = record(raw);
      const key = a ? point(a.publicKey) : null;
      if (!a || !key || !exact(a, ['deviceId', 'enrollmentId', 'publicKey', 'fingerprint', 'grantRevision', 'name', 'addedAt']) ||
          !workroomPeerApprovalUuid(a.deviceId) || !workroomPeerApprovalUuid(a.enrollmentId) || a.fingerprint !== sha256(key) ||
          !Number.isSafeInteger(a.grantRevision) || (a.grantRevision as number) < 1 || (a.grantRevision as number) >= (v.nextGrant as number) ||
          typeof a.name !== 'string' || !time(a.addedAt)) throw Error('CROSS_DEVICE_APPROVER_STORE');
      approvers.push(a as Stored['approvers'][number]);
    }
    if (new Set(approvers.map(a => a.deviceId)).size !== approvers.length || new Set(approvers.map(a => a.fingerprint)).size !== approvers.length) throw Error('CROSS_DEVICE_APPROVER_STORE');
    return { version: 1, revision: v.revision as number, nextGrant: v.nextGrant as number, approvers };
  }

  private mutate<T>(change: (data: Stored) => T | null): T | null {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    return withPortalFileLockCoordinator(this.file, () => {
      const data = this.load();
      const result = change(data);
      if (result === null) return null;
      data.revision += 1;
      writePrivateFileAtomically(this.directory, this.file, JSON.stringify(data));
      return result;
    });
  }

  /** The registered approvers for the approval host. Throws when the file cannot be read: never 「nobody registered」. */
  approvers(): CrossDeviceApprover[] {
    return this.load().approvers.map(a => ({
      fingerprint: a.fingerprint, publicKey: point(a.publicKey)!, grantRevision: a.grantRevision, mobileDeviceId: a.deviceId, mobileEnrollmentId: a.enrollmentId,
    }));
  }

  /** The start gate's question. A file that cannot be read counts as registered, so a task is held rather than started. */
  hasApprovers(): boolean {
    try { return this.load().approvers.length > 0; } catch { return true; }
  }

  review(candidates: readonly CrossDeviceApproverCandidate[]): CrossDeviceApproverReview {
    const data = this.load();
    const registered = new Set(data.approvers.map(a => a.fingerprint));
    return {
      revision: data.revision,
      approvers: data.approvers.map(a => ({ deviceId: a.deviceId, enrollmentId: a.enrollmentId, fingerprint: a.fingerprint,
        code: crossDeviceApproverCode(a.fingerprint), name: a.name, grantRevision: a.grantRevision, addedAt: a.addedAt })),
      candidates: candidates.flatMap(c => {
        if (c.biometricPublicKey.length !== 65 || c.biometricPublicKey[0] !== 4) return [];
        const fingerprint = sha256(c.biometricPublicKey);
        return registered.has(fingerprint) ? [] : [{ deviceId: c.deviceId, enrollmentId: c.enrollmentId, fingerprint, code: crossDeviceApproverCode(fingerprint), name: displayName(c.name) }];
      }).slice(0, 16),
    };
  }

  /**
   * Called only after the owner proof was verified (`CrossDeviceApproverProofVerifier`). The phone must be in the issuer-signed
   * directory read just now with the same device, enrollment and key the owner saw; a phone re-enrolled with another key is
   * replaced with a new grant revision. Null on a changed list (the revision moved) or a phone no longer in the directory.
   */
  add(args: CrossDeviceApproverAddArgs, candidates: readonly CrossDeviceApproverCandidate[]): CrossDeviceApproverEntry | null {
    const candidate = candidates.find(c => c.deviceId === args.deviceId && c.enrollmentId === args.enrollmentId &&
      c.biometricPublicKey.length === 65 && c.biometricPublicKey[0] === 4 && sha256(c.biometricPublicKey) === args.fingerprint);
    if (!candidate) return null;
    return this.mutate(data => {
      if (data.revision !== args.expectedRevision || data.approvers.some(a => a.fingerprint === args.fingerprint)) return null;
      const others = data.approvers.filter(a => a.deviceId !== args.deviceId);
      if (others.length >= CROSS_DEVICE_APPROVER_MAX) return null;
      const entry = { deviceId: args.deviceId, enrollmentId: args.enrollmentId, publicKey: Buffer.from(candidate.biometricPublicKey).toString('base64url'),
        fingerprint: args.fingerprint, grantRevision: data.nextGrant, name: displayName(candidate.name), addedAt: this.now() };
      data.nextGrant += 1;
      data.approvers = [...others, entry];
      return { deviceId: entry.deviceId, enrollmentId: entry.enrollmentId, fingerprint: entry.fingerprint, code: crossDeviceApproverCode(entry.fingerprint),
        name: entry.name, grantRevision: entry.grantRevision, addedAt: entry.addedAt };
    });
  }

  remove(fingerprint: string, expectedRevision: number): boolean {
    if (!workroomPeerApprovalFingerprint(fingerprint) || !Number.isSafeInteger(expectedRevision)) return false;
    return this.mutate(data => {
      if (data.revision !== expectedRevision || !data.approvers.some(a => a.fingerprint === fingerprint)) return null;
      data.approvers = data.approvers.filter(a => a.fingerprint !== fingerprint);
      return true;
    }) === true;
  }
}
