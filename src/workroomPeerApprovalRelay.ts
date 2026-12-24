import type { WorkroomPeerApprovalHost } from './workroomPeerApprovalHost';
import { isCommunityDeviceRef } from './remoteCommunity';
import {
  WORKROOM_PEER_APPROVAL_PURPOSES, parseSignedWorkroomPeerApprovalChallenge, parseWorkroomPeerApprovalReceipt, workroomPeerApprovalFingerprint,
  workroomPeerApprovalSignature, workroomPeerApprovalUuid,
  type SignedWorkroomPeerApprovalChallenge, type WorkroomPeerApprovalBinding, type WorkroomPeerApprovalReceipt,
} from './workroomPeerApprovalProtocol';

export const WORKROOM_PEER_APPROVAL_REQUEST = 'workroom-peer-approval.request';
export const WORKROOM_PEER_APPROVAL_CONTROL_KIND = 'workroom-peer-approval';
export const WORKROOM_PEER_APPROVAL_FEATURE = 'workroom-peer-approval-v1';
export const WORKROOM_PEER_APPROVAL_ANY_FEATURE = 'workroom-peer-approval-any-v1';
export const WORKROOM_PEER_APPROVAL_COMMUNITY_FEATURE = 'workroom-peer-approval-community-v1';
/**
 * This Mac takes `inbox-screen` (2026-12-17): the inbox with Screen-registered Workroom opens in it. An approver asks for it
 * only when the Mac says so; a plain `inbox` never carries a Screen open, so an older approver app keeps its whole inbox.
 */
export const WORKROOM_PEER_APPROVAL_SCREEN_FEATURE = 'workroom-peer-approval-screen-v1';

export type WorkroomPeerApprovalProxyAction =
  | { action: 'identify' }
  | { action: 'inbox' }
  | { action: 'inbox-screen' }
  | { action: 'enroll'; publicKey: string }
  | { action: 'approve'; nonce: string; signature: string };
export type WorkroomPeerApprovalRelayOperation =
  | { operation: 'proxy'; route: string; command: WorkroomPeerApprovalProxyAction }
  | { operation: 'enroll'; publicKey: string }
  | { operation: 'choices' }
  | { operation: 'routes' }
  | { operation: 'begin'; workroomSessionId: string; approverKeyFingerprint: string }
  | { operation: 'begin-any'; workroomSessionId: string }
  | { operation: 'inbox' }
  | { operation: 'inbox-screen' }
  | { operation: 'approve'; nonce: string; signature: string }
  | { operation: 'reopen'; nonce: string; workroomSessionId: string }
  | { operation: 'status' | 'cancel'; nonce: string };

type Base = { type: typeof WORKROOM_PEER_APPROVAL_REQUEST; requestId: string; sessionToken: string };
export type WorkroomPeerApprovalRelayRequest = Base & WorkroomPeerApprovalRelayOperation;
type Enrollment = { hostId: string; hostPublicKey: string; fingerprint: string };
type Choice = { name: string; fingerprint: string };
export type WorkroomPeerApprovalConfiguration = { choices: Choice[]; approvalEnabled: boolean };
type Configuration = WorkroomPeerApprovalConfiguration;
export type WorkroomPeerApprovalRoute = { ref: string; name: string };
export const WORKROOM_PEER_APPROVAL_ROUTE_LIMIT = 16;
type ResponseBody = SignedWorkroomPeerApprovalChallenge | SignedWorkroomPeerApprovalChallenge[] | WorkroomPeerApprovalReceipt | Enrollment | Configuration | { hostId: string } | { routes: WorkroomPeerApprovalRoute[] };
const failureCodes = ['invalid', 'unavailable', 'refused', 'sequence-lost'] as const;
export type WorkroomPeerApprovalRelayResult =
  | { type: 'workroom-peer-approval.result'; requestId: string; ok: true; body: ResponseBody }
  | { type: 'workroom-peer-approval.result'; requestId: string; ok: false; error: typeof failureCodes[number] };

type Requester = Pick<WorkroomPeerApprovalBinding, 'controllerSessionId' | 'requesterDeviceId' | 'requesterKeyFingerprint'>;
export type WorkroomPeerApprovalRelayActor = Readonly<Requester>;

type RelayOptions = {
  host: WorkroomPeerApprovalHost;
  /** Look up the current opt-in grant. This callback must never grant permissions. */
  grantRevision: (actor: WorkroomPeerApprovalRelayActor, workroomSessionId: string, approverKeyFingerprint: string) => number | null;
  /** Map the authenticated transport principal to a separately enrolled approval key. */
  approverKey: (actor: WorkroomPeerApprovalRelayActor) => string | null;
  enroll?: (actor: WorkroomPeerApprovalRelayActor, key: string) => Enrollment | null;
  configuration?: (actor: WorkroomPeerApprovalRelayActor) => Configuration;
  refreshApprover?: (actor: WorkroomPeerApprovalRelayActor, fingerprint: string) => Promise<boolean>;
  /** This actor's app read its inbox with Screen opens (`inbox-screen`): it can show and approve them. */
  screenCapableActor?: (actor: WorkroomPeerApprovalRelayActor) => void;
};

export function isWorkroomPeerPublicKey(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{86}[AEIMQUYcgkosw048]$/.test(value);
}

function proxyAction(value: unknown): WorkroomPeerApprovalProxyAction | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const count = Object.keys(row).length;
  if ((row.action === 'identify' || row.action === 'inbox' || row.action === 'inbox-screen') && count === 1) return { action: row.action };
  if (row.action === 'enroll' && count === 2 && isWorkroomPeerPublicKey(row.publicKey)) return { action: row.action, publicKey: row.publicKey };
  if (row.action === 'approve' && count === 3 && workroomPeerApprovalFingerprint(row.nonce) && workroomPeerApprovalSignature(row.signature)) {
    return { action: row.action, nonce: row.nonce, signature: row.signature };
  }
  return null;
}

export function workroomPeerApprovalRelayRequestId(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  return row.type === WORKROOM_PEER_APPROVAL_REQUEST && workroomPeerApprovalUuid(row.requestId) ? row.requestId : null;
}

export function parseWorkroomPeerApprovalRelayRequest(value: unknown): WorkroomPeerApprovalRelayRequest | null {
  const requestId = workroomPeerApprovalRelayRequestId(value);
  if (!requestId) return null;
  const row = value as Record<string, unknown>;
  const { sessionToken, operation } = row;
  if (typeof sessionToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(sessionToken)) return null;
  const base = { type: WORKROOM_PEER_APPROVAL_REQUEST, requestId, sessionToken } as const;
  // The transport supplies identities. A request with extra authority fields is malformed.
  const count = Object.keys(row).length;
  switch (operation) {
    case 'proxy': {
      const command = proxyAction(row.command);
      return count === 6 && isCommunityDeviceRef(row.route) && command ? { ...base, operation, route: row.route, command } : null;
    }
    case 'enroll':
      return count === 5 && isWorkroomPeerPublicKey(row.publicKey) ? { ...base, operation, publicKey: row.publicKey } : null;
    case 'choices':
    case 'routes':
      return count === 4 ? { ...base, operation } : null;
    case 'begin':
      return count === 6 && workroomPeerApprovalUuid(row.workroomSessionId) && workroomPeerApprovalFingerprint(row.approverKeyFingerprint)
        ? { ...base, operation, workroomSessionId: row.workroomSessionId, approverKeyFingerprint: row.approverKeyFingerprint } : null;
    case 'begin-any':
      return count === 5 && workroomPeerApprovalUuid(row.workroomSessionId)
        ? { ...base, operation, workroomSessionId: row.workroomSessionId } : null;
    case 'inbox':
    case 'inbox-screen':
      return count === 4 ? { ...base, operation } : null;
    case 'approve':
      return count === 6 && workroomPeerApprovalFingerprint(row.nonce) && workroomPeerApprovalSignature(row.signature)
        ? { ...base, operation, nonce: row.nonce, signature: row.signature } : null;
    case 'reopen':
      return count === 6 && workroomPeerApprovalFingerprint(row.nonce) && workroomPeerApprovalUuid(row.workroomSessionId)
        ? { ...base, operation, nonce: row.nonce, workroomSessionId: row.workroomSessionId } : null;
    case 'status':
    case 'cancel':
      return count === 5 && workroomPeerApprovalFingerprint(row.nonce) ? { ...base, operation, nonce: row.nonce } : null;
    default: return null;
  }
}

/** A signed challenge whose `purpose` is a string this build does not know. */
export function unknownPurposeRow(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const challenge = (value as Record<string, unknown>).challenge;
  if (!challenge || typeof challenge !== 'object' || Array.isArray(challenge) || !Object.hasOwn(challenge, 'purpose')) return false;
  const purpose = (challenge as Record<string, unknown>).purpose;
  return typeof purpose === 'string' && !(WORKROOM_PEER_APPROVAL_PURPOSES as readonly string[]).includes(purpose);
}

export function parseWorkroomPeerApprovalRelayResult(value: Record<string, unknown>): WorkroomPeerApprovalRelayResult | null {
  const { requestId, body, error } = value;
  if (value.type !== 'workroom-peer-approval.result' || !workroomPeerApprovalUuid(requestId) || Object.keys(value).length !== 4) return null;
  if (value.ok === false && failureCodes.includes(error as typeof failureCodes[number])) {
    return refuseWorkroomPeerApprovalRelay(requestId, error as typeof failureCodes[number]);
  }
  if (value.ok !== true) return null;
  let parsed: ResponseBody | null;
  if (Array.isArray(body) && body.length <= 8) {
    // A row of a purpose this build does not know is skipped, not a reason to drop the whole inbox (forward compatible);
    // a row of a known purpose that does not validate still fails it.
    const rows = body.filter(row => !unknownPurposeRow(row)).map(parseSignedWorkroomPeerApprovalChallenge);
    parsed = rows.every(row => row !== null) ? rows : null;
  } else {
    parsed = parseSignedWorkroomPeerApprovalChallenge(body) ?? parseWorkroomPeerApprovalReceipt(body) ?? parseConfiguration(body);
  }
  return parsed === null ? null : { type: 'workroom-peer-approval.result', requestId, ok: true, body: parsed };
}

function parseConfiguration(value: unknown): Enrollment | Configuration | { hostId: string } | { routes: WorkroomPeerApprovalRoute[] } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length === 1 && Array.isArray(row.routes) && row.routes.length <= WORKROOM_PEER_APPROVAL_ROUTE_LIMIT) {
    const routes: WorkroomPeerApprovalRoute[] = [];
    for (const route of row.routes) {
      if (!route || typeof route !== 'object' || Array.isArray(route) || Object.keys(route).length !== 2 ||
          !isCommunityDeviceRef(route.ref) || typeof route.name !== 'string' || !route.name.trim() ||
          new TextEncoder().encode(route.name).length > 240 || /[\p{Cc}\p{Cf}]/u.test(route.name) ||
          routes.some(existing => existing.ref === route.ref)) return null;
      routes.push({ ref: route.ref, name: route.name });
    }
    return { routes };
  }
  if (Object.keys(row).length === 1 && workroomPeerApprovalUuid(row.hostId)) return { hostId: row.hostId };
  if (Object.keys(row).length === 3 && workroomPeerApprovalUuid(row.hostId) &&
      isWorkroomPeerPublicKey(row.hostPublicKey) && workroomPeerApprovalFingerprint(row.fingerprint)) {
    return { hostId: row.hostId, hostPublicKey: row.hostPublicKey, fingerprint: row.fingerprint };
  }
  if (Object.keys(row).length !== 2 || typeof row.approvalEnabled !== 'boolean' || !Array.isArray(row.choices) || row.choices.length > 8) return null;
  const choices: Choice[] = [];
  for (const choice of row.choices) {
    if (!choice || typeof choice !== 'object' || Array.isArray(choice) || Object.keys(choice).length !== 2 ||
        !workroomPeerApprovalFingerprint(choice.fingerprint) || typeof choice.name !== 'string' || !choice.name.trim() ||
        new TextEncoder().encode(choice.name).length > 240 || /[\p{Cc}\p{Cf}]/u.test(choice.name) ||
        choices.some(existing => existing.fingerprint === choice.fingerprint)) return null;
    choices.push({ name: choice.name, fingerprint: choice.fingerprint });
  }
  return { choices, approvalEnabled: row.approvalEnabled };
}

type Failure = Extract<WorkroomPeerApprovalRelayResult, { ok: false }>;
export function refuseWorkroomPeerApprovalRelay(requestId: string, error: Failure['error']): Failure {
  return { type: 'workroom-peer-approval.result', requestId, ok: false, error };
}

/** The encrypted relay can spend a receipt only after the exact reconnect passes ordinary Workroom authorization. */
export class WorkroomPeerApprovalRelay {
  constructor(private readonly options: RelayOptions) {}

  get hostId(): string { return this.options.host.hostId; }

  private async approverAvailable(actor: WorkroomPeerApprovalRelayActor, fingerprint: string): Promise<boolean> {
    try { return await (this.options.refreshApprover?.(actor, fingerprint) ?? true); }
    catch { return false; }
  }

  async perform(request: WorkroomPeerApprovalRelayRequest, actor: WorkroomPeerApprovalRelayActor, active: () => boolean,
    authorizeRoom: (sessionId: string, approvalActive: () => boolean) => Promise<boolean>): Promise<WorkroomPeerApprovalRelayResult> {
    const refuse = () => refuseWorkroomPeerApprovalRelay(request.requestId, 'refused');
    if (!active()) return refuse();
    const { host } = this.options;
    let body: ResponseBody | null = null;
    switch (request.operation) {
      case 'proxy':
      case 'routes': return refuse();
      case 'enroll': body = this.options.enroll?.(actor, request.publicKey) ?? null; break;
      case 'choices': body = this.options.configuration?.(actor) ?? null; break;
      case 'begin': {
        const { workroomSessionId, approverKeyFingerprint } = request;
        if (this.options.approverKey(actor) === approverKeyFingerprint) break;
        const grantRevision = this.options.grantRevision(actor, workroomSessionId, approverKeyFingerprint);
        if (grantRevision !== null && (!this.options.refreshApprover || await this.options.refreshApprover(actor, approverKeyFingerprint)) && active()) {
          body = await host.begin({ ...actor, workroomSessionId, approverKeyFingerprint, grantRevision }, request.requestId);
        }
        break;
      }
      case 'begin-any': {
        const { workroomSessionId } = request;
        const ownKey = this.options.approverKey(actor);
        const choices = this.options.configuration?.(actor).choices ?? [];
        const results = await Promise.all(choices.map(async ({ fingerprint }) => {
          if (fingerprint === ownKey) return null;
          const grantRevision = this.options.grantRevision(actor, workroomSessionId, fingerprint);
          if (grantRevision === null || !await this.approverAvailable(actor, fingerprint)) return null;
          return { ...actor, workroomSessionId, approverKeyFingerprint: fingerprint, grantRevision };
        }));
        if (active()) body = await host.beginMany(results.filter(binding => binding !== null), request.requestId);
        break;
      }
      case 'inbox':
      case 'inbox-screen':
      case 'approve': {
        if (request.operation === 'inbox-screen') this.options.screenCapableActor?.(actor);
        const key = this.options.approverKey(actor);
        if (!key) break;
        const approverActive = () => active() && this.options.approverKey(actor) === key;
        body = request.operation === 'approve' ? await host.approve(key, request.nonce, request.signature, approverActive)
          : await host.pending(key, { screen: request.operation === 'inbox-screen' });
        if (!approverActive()) return refuse();
        break;
      }
      case 'status': body = host.status(actor, request.nonce); break;
      case 'cancel': body = host.cancel(actor, request.nonce); break;
      case 'reopen': {
        const { workroomSessionId, nonce } = request;
        const bindings = host.approvedForRoom(actor, workroomSessionId, nonce);
        const approvalActive = () => active() && host.approvedForRoom(actor, workroomSessionId, nonce).length > 0;
        if (bindings.length && await authorizeRoom(workroomSessionId, approvalActive)) {
          const available = await Promise.all(bindings.map(binding => this.approverAvailable(actor, binding.approverKeyFingerprint)));
          if (active()) for (const [index, binding] of bindings.entries()) {
            if (available[index] && (body = host.consume(binding, nonce))) break;
          }
        }
        break;
      }
    }
    return body !== null && active()
      ? { type: 'workroom-peer-approval.result', requestId: request.requestId, ok: true, body }
      : refuse();
  }
}
