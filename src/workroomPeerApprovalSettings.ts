import { createHash, createPrivateKey, createPublicKey, ECDH, generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { pathEntryExists, readPrivateFileStrict, writePrivateFileAtomically } from './remoteControlHostVault';
import { withPortalFileLockCoordinator } from './portalFileLock';
import { WorkroomPeerApprovalHost } from './workroomPeerApprovalHost';
import { isWorkroomPeerPublicKey, WorkroomPeerApprovalRelay, type WorkroomPeerApprovalRelayActor } from './workroomPeerApprovalRelay';
import {
  AGENT_MOBILE_CONFIRMATION, SCREEN_WORKROOM_PEER_OPEN, agentMobileConfirmationLabel, workroomPeerApprovalFingerprint, workroomPeerApprovalUuid,
} from './workroomPeerApprovalProtocol';
import { parseWorkroomPeerApprovalGuest, workroomPeerGuestActor, type WorkroomPeerApprovalGuest } from './workroomPeerApprovalForward';

import type { AgentMobileConfirmationRequest } from './agentMobileConfirmation';

type Actor = WorkroomPeerApprovalRelayActor;
type Registration = { actor: Actor; name: string };
type Approver = { actor: Actor; key: string; fingerprint: string; guest?: WorkroomPeerApprovalGuest };
type Grant = { requester: Actor; approver: Approver; revision: number };
type Selection = { sessionId: string; fingerprint: string };
type AgentApprover = { approver: Approver; revision: number };
/**
 * `screenApprovers` (2026-12-17): the devices the owner chose to approve opening this Mac's Screen-registered Workroom from a
 * registered phone that is not holding Face ID itself (docs/claude/screen-workroom.md 「다른 기기에서 승인」). Other Macs may be one.
 */
/**
 * `screenCapable` (2026-12-17 review): approval keys whose app read an inbox with Screen opens (`inbox-screen`), so it can show
 * and approve them. Only those are offered as Screen approvers and only those get a Screen open; an older approver app never
 * sees one. Newest last, at most `MAX_SCREEN_CAPABLE`.
 */
type StoredSettings = { hostId: string; revision: number; signer: string; grants: Grant[]; agentApprovers?: AgentApprover[]; screenApprovers?: AgentApprover[]; screenCapable?: string[] };
/** One waiting Screen open, as the Screen listener names it. `screenHostId` is the Screen Workroom's relay host id (UUID v8). */
export type ScreenPeerOpen = { screenHostId: string; deviceFp: string; possessionKeyHash: string; openId: string };
const MAX_CONNECTIONS = 8;
const MAX_GRANTS = MAX_CONNECTIONS * MAX_CONNECTIONS;
const CANDIDATE_TTL_MS = 10 * 60_000;
const MAX_SCREEN_CAPABLE = 64;

export interface WorkroomPeerApprovalReview {
  revision: number;
  candidates: { sessionId: string; fingerprint: string; name: string; agentEligible?: boolean; screenEligible?: boolean }[];
  grants: { requesterSessionId: string; approverSessionId: string; fingerprint: string }[];
  agentApprovers?: Selection[];
  screenApprovers?: Selection[];
}

function sameActor(a: Actor, b: Actor): boolean {
  return a.controllerSessionId === b.controllerSessionId && a.requesterDeviceId === b.requesterDeviceId &&
    a.requesterKeyFingerprint === b.requesterKeyFingerprint;
}

function validActor(value: unknown): value is Actor {
  if (!value || typeof value !== 'object') return false;
  const actor = value as Actor;
  return Object.keys(actor).length === 3 && workroomPeerApprovalUuid(actor.controllerSessionId) &&
    workroomPeerApprovalUuid(actor.requesterDeviceId) && workroomPeerApprovalFingerprint(actor.requesterKeyFingerprint);
}

function approver(actor: Actor, key: string): Approver | null {
  if (!validActor(actor) || !isWorkroomPeerPublicKey(key)) return null;
  try {
    const point = Buffer.from(key, 'base64url');
    if (point.length !== 65 || point[0] !== 4 || !Buffer.from(ECDH.convertKey(point, 'prime256v1')).equals(point)) return null;
    return { actor, key, fingerprint: createHash('sha256').update(point).digest('hex') };
  } catch { return null; }
}

type Inputs = {
  registration: (sessionId: string) => Registration | null;
  active: (actor: Actor) => boolean;
  room: (actor: Actor, sessionId: string) => string | null;
  guestAvailable?: (guest: WorkroomPeerApprovalGuest) => Promise<boolean>;
  /**
   * The label of a Screen open that is still waiting on its connection (`screenWorkroomPeerOpenLabel`), or null once that
   * connection ended or the device is no longer registered for the Workroom: the challenge is then revoked.
   */
  screenRequest?: (open: ScreenPeerOpen) => string | null;
  now?: () => number;
};

function screenActor(open: ScreenPeerOpen): Actor {
  return { controllerSessionId: open.screenHostId, requesterDeviceId: open.deviceFp, requesterKeyFingerprint: open.possessionKeyHash };
}

/** The local owner is the only writer of grants. Relay controllers can nominate their own keys for review. */
export class WorkroomPeerApprovalSettings {
  readonly relay: WorkroomPeerApprovalRelay;
  private readonly path: string;
  private readonly candidates = new Map<string, Approver & { expiresAt: number }>();
  private readonly now: () => number;
  private record: StoredSettings | null;
  private signer: KeyObject | null;
  private readonly host: WorkroomPeerApprovalHost;

  constructor(private readonly directory: string, readonly hostId: string, private readonly inputs: Inputs) {
    this.path = join(directory, 'workroom-peer-approval.json');
    this.now = inputs.now ?? Date.now;
    this.record = this.load();
    this.signer = this.record ? this.readSigner(this.record.signer) : null;
    this.host = new WorkroomPeerApprovalHost(hostId, {
      binding: binding => {
        const actor = { controllerSessionId: binding.controllerSessionId, requesterDeviceId: binding.requesterDeviceId,
          requesterKeyFingerprint: binding.requesterKeyFingerprint };
        if (binding.purpose === SCREEN_WORKROOM_PEER_OPEN) {
          const selected = this.screenApprover(binding.approverKeyFingerprint);
          const label = selected?.revision === binding.grantRevision ? this.inputs.screenRequest?.({
            screenHostId: binding.controllerSessionId, deviceFp: binding.requesterDeviceId,
            possessionKeyHash: binding.requesterKeyFingerprint, openId: binding.workroomSessionId,
          }) ?? null : null;
          return selected && label ? { approverPublicKey: Buffer.from(selected.approver.key, 'base64url'), workroomLabel: label } : null;
        }
        if (binding.purpose === AGENT_MOBILE_CONFIRMATION) {
          const selected = this.agentApprover(binding.approverKeyFingerprint);
          return selected?.revision === binding.grantRevision ? {
            approverPublicKey: Buffer.from(selected.approver.key, 'base64url'),
            workroomLabel: agentMobileConfirmationLabel(binding.workroomSessionId),
          } : null;
        }
        const grant = this.grantFor(actor, binding.approverKeyFingerprint);
        const workroomLabel = grant && grant.revision === binding.grantRevision ? this.inputs.room(actor, binding.workroomSessionId) : null;
        return workroomLabel && grant ? { approverPublicKey: Buffer.from(grant.approver.key, 'base64url'), workroomLabel } : null;
      },
      signChallenge: async bytes => {
        if (!this.signer) throw new Error('WORKROOM_PEER_SIGNER_MISSING');
        return sign('sha256', bytes, { key: this.signer, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      },
    });
    this.relay = new WorkroomPeerApprovalRelay({
      host: this.host,
      grantRevision: (actor, room, key) => this.inputs.room(actor, room) ? this.grantFor(actor, key)?.revision ?? null : null,
      approverKey: actor => this.localApprover(actor)?.fingerprint ?? null,
      // An approval key not chosen yet (a fresh nomination) reads `inbox-screen` too: that is how the dialog learns it can
      // be offered for Screen opens before the owner picks it.
      screenCapableActor: actor => this.noteScreenCapable(this.localApprover(actor)?.fingerprint ?? this.candidateKey(actor)),
      enroll: (actor, key) => this.nominate(actor, key),
      refreshApprover: async (actor, fingerprint) => {
        const grant = this.grantFor(actor, fingerprint);
        if (!grant) return false;
        if (!grant.approver.guest) return true;
        return await this.inputs.guestAvailable?.(grant.approver.guest) === true &&
          this.grantFor(actor, fingerprint)?.revision === grant.revision;
      },
      configuration: actor => {
        const choices = this.grantsFor(actor).flatMap(grant => {
          const name = this.approverName(grant.approver);
          return name ? [{ name, fingerprint: grant.approver.fingerprint }] : [];
        });
        return {
          choices,
          approvalEnabled: this.localApprover(actor) !== null,
        };
      },
    });
  }

  private load(): StoredSettings | null {
    const raw = readPrivateFileStrict(this.path);
    if (raw === null && !pathEntryExists(this.path)) return null;
    if (!raw || raw.length > 128_000) throw new Error('WORKROOM_PEER_SETTINGS_UNAVAILABLE');
    const stored: StoredSettings = JSON.parse(raw);
    if (!workroomPeerApprovalUuid(stored.hostId)) throw new Error('WORKROOM_PEER_SETTINGS_INVALID');
    if (stored.hostId !== this.hostId) return null;
    if (!Number.isSafeInteger(stored.revision) || stored.revision < 0 || typeof stored.signer !== 'string' ||
        !Array.isArray(stored.grants) || stored.grants.length > MAX_GRANTS) throw new Error('WORKROOM_PEER_SETTINGS_INVALID');
    const requesters = new Map<string, {actor:Actor;approvers:Set<string>}>();
    const approverKeys = new Map<string, string>();
    const approvalKeys = new Map<string, string>();
    for (const grant of stored.grants) {
      if (!validActor(grant.requester) || !validActor(grant.approver?.actor) ||
          approver(grant.approver.actor, grant.approver.key)?.fingerprint !== grant.approver.fingerprint ||
          !Number.isSafeInteger(grant.revision) || grant.revision < 1 || grant.revision > stored.revision ||
          grant.requester.requesterDeviceId === grant.approver.actor.requesterDeviceId) {
        throw new Error('WORKROOM_PEER_SETTINGS_INVALID');
      }
      if (grant.approver.guest !== undefined) {
        const guest = parseWorkroomPeerApprovalGuest(grant.approver.guest);
        if (!guest || !sameActor(workroomPeerGuestActor(guest), grant.approver.actor) ||
            ('kind' in guest && guest.keyFingerprint !== grant.approver.fingerprint)) throw new Error('WORKROOM_PEER_SETTINGS_INVALID');
      }
      const requester = requesters.get(grant.requester.controllerSessionId) ?? {actor:grant.requester,approvers:new Set<string>()};
      const approverId = grant.approver.actor.controllerSessionId;
      if (!sameActor(requester.actor,grant.requester) || requester.approvers.has(approverId) ||
          requester.approvers.size >= MAX_CONNECTIONS) throw new Error('WORKROOM_PEER_SETTINGS_INVALID');
      requester.approvers.add(approverId);
      requesters.set(grant.requester.controllerSessionId,requester);
      const assigned = approverKeys.get(grant.approver.actor.controllerSessionId);
      const keyOwner = approvalKeys.get(grant.approver.fingerprint);
      if (assigned && assigned !== grant.approver.fingerprint || keyOwner && keyOwner !== approverId) throw new Error('WORKROOM_PEER_SETTINGS_INVALID');
      approverKeys.set(grant.approver.actor.controllerSessionId, grant.approver.fingerprint);
      approvalKeys.set(grant.approver.fingerprint, approverId);
    }
    // Agent approvers are never other Macs; Screen approvers may be (a Mac approves in Viewer with Touch ID).
    for (const [list, macAllowed] of [[stored.agentApprovers, false], [stored.screenApprovers, true]] as const) {
      if (list !== undefined && (!Array.isArray(list) || list.length > MAX_CONNECTIONS)) throw new Error('WORKROOM_PEER_SETTINGS_INVALID');
      const devices = new Set<string>();
      for (const entry of list ?? []) {
        const selected = entry?.approver;
        const guest = selected?.guest === undefined ? null : parseWorkroomPeerApprovalGuest(selected.guest);
        if (!selected || !validActor(selected.actor) ||
            approver(selected.actor, selected.key)?.fingerprint !== selected.fingerprint ||
            !Number.isSafeInteger(entry.revision) || entry.revision < 1 || entry.revision > stored.revision ||
            (selected.guest !== undefined && (!guest || ('kind' in guest && (!macAllowed || guest.keyFingerprint !== selected.fingerprint)) ||
              !sameActor(workroomPeerGuestActor(guest), selected.actor))) ||
            devices.has(selected.actor.controllerSessionId) || approvalKeys.has(selected.fingerprint) &&
              approvalKeys.get(selected.fingerprint) !== selected.actor.controllerSessionId ||
            approverKeys.has(selected.actor.controllerSessionId) && approverKeys.get(selected.actor.controllerSessionId) !== selected.fingerprint) {
          throw new Error('WORKROOM_PEER_SETTINGS_INVALID');
        }
        devices.add(selected.actor.controllerSessionId);
        approvalKeys.set(selected.fingerprint, selected.actor.controllerSessionId);
        approverKeys.set(selected.actor.controllerSessionId, selected.fingerprint);
      }
    }
    if (requesters.size > MAX_CONNECTIONS) throw new Error('WORKROOM_PEER_SETTINGS_INVALID');
    if (stored.screenCapable !== undefined && (!Array.isArray(stored.screenCapable) || stored.screenCapable.length > MAX_SCREEN_CAPABLE ||
        !stored.screenCapable.every(key => workroomPeerApprovalFingerprint(key)) ||
        new Set(stored.screenCapable).size !== stored.screenCapable.length)) throw new Error('WORKROOM_PEER_SETTINGS_INVALID');
    return stored;
  }

  private readSigner(raw: string): KeyObject {
    if (!/^[A-Za-z0-9_-]{100,400}$/.test(raw)) throw new Error('WORKROOM_PEER_SIGNER_INVALID');
    const key = createPrivateKey({ key: Buffer.from(raw, 'base64url'), type: 'pkcs8', format: 'der' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('WORKROOM_PEER_SIGNER_INVALID');
    return key;
  }

  private save(record: StoredSettings): void {
    writePrivateFileAtomically(this.directory, this.path, JSON.stringify(record));
    this.record = record;
  }

  private refresh(): void {
    const current = this.load();
    if (this.record?.signer !== current?.signer) this.signer = current ? this.readSigner(current.signer) : null;
    this.record = current;
  }

  private ensureSigner(): KeyObject {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    return withPortalFileLockCoordinator(this.path, () => {
      this.refresh();
      if (this.signer) return this.signer;
      const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const signer = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url');
      this.save({ hostId: this.hostId, revision: 0, signer, grants: [] });
      this.signer = privateKey;
      return privateKey;
    });
  }

  private isRegistered(actor: Actor): boolean {
    const current = this.inputs.registration(actor.controllerSessionId);
    return !!current && sameActor(actor, current.actor);
  }

  private approverGrant(actor: Actor): Grant | null {
    this.refresh();
    return this.isRegistered(actor) ? this.record?.grants.find(grant =>
      !grant.approver.guest && sameActor(grant.approver.actor, actor) && this.isRegistered(grant.requester)) ?? null : null;
  }

  private localApprover(actor: Actor): Approver | null {
    const grant = this.approverGrant(actor);
    if (grant) return grant.approver;
    return this.isRegistered(actor) ? [...this.record?.agentApprovers ?? [], ...this.record?.screenApprovers ?? []].find(entry =>
      !entry.approver.guest && sameActor(entry.approver.actor, actor))?.approver ?? null : null;
  }

  private screenApprover(fingerprint: string): AgentApprover | null {
    this.refresh();
    return this.record?.screenApprovers?.find(entry =>
      entry.approver.fingerprint === fingerprint && this.approverName(entry.approver) !== null) ?? null;
  }

  private agentApprover(fingerprint: string): AgentApprover | null {
    this.refresh();
    return this.record?.agentApprovers?.find(entry =>
      entry.approver.fingerprint === fingerprint && this.approverName(entry.approver) !== null) ?? null;
  }

  private approverName(device: Approver): string | null {
    if (device.guest) return this.inputs.guestAvailable ? device.guest.name : null;
    const registration = this.inputs.registration(device.actor.controllerSessionId);
    return registration && sameActor(device.actor, registration.actor) ? registration.name : null;
  }

  private guestApprover(guest: WorkroomPeerApprovalGuest): Approver | null {
    this.refresh();
    const actor = workroomPeerGuestActor(guest);
    return this.record?.grants.find(grant => sameActor(grant.approver.actor, actor) &&
      grant.approver.guest?.ticket === guest.ticket && this.isRegistered(grant.requester))?.approver
      ?? [...this.record?.agentApprovers ?? [], ...this.record?.screenApprovers ?? []].find(entry => sameActor(entry.approver.actor, actor) &&
        entry.approver.guest?.ticket === guest.ticket)?.approver ?? null;
  }

  private candidateKey(actor: Actor): string | null {
    const candidate = this.candidates.get(actor.controllerSessionId);
    return candidate && sameActor(candidate.actor, actor) && candidate.expiresAt > this.now() ? candidate.fingerprint : null;
  }

  private screenCapable(fingerprint: string): boolean {
    return this.record?.screenCapable?.includes(fingerprint) === true;
  }

  /** Remember (once, on disk) that this approval key's app reads Screen opens. Never grants anything by itself. */
  private noteScreenCapable(fingerprint: string | null): void {
    if (!fingerprint || !workroomPeerApprovalFingerprint(fingerprint) || !pathEntryExists(this.path)) return;
    this.refresh();
    if (!this.record || this.screenCapable(fingerprint)) return;
    withPortalFileLockCoordinator(this.path, () => {
      this.refresh();
      const record = this.record;
      if (!record || record.screenCapable?.includes(fingerprint)) return;
      this.save({ ...record, screenCapable: [...record.screenCapable ?? [], fingerprint].slice(-MAX_SCREEN_CAPABLE) });
    });
  }

  nominateGuest(guest: WorkroomPeerApprovalGuest, key: string) {
    if (!this.inputs.guestAvailable) return null;
    const candidate = approver(workroomPeerGuestActor(guest), key);
    if (!candidate || ('kind' in guest && candidate.fingerprint !== guest.keyFingerprint)) return null;
    return this.storeCandidate({ ...candidate, guest });
  }

  async guestInbox(guest: WorkroomPeerApprovalGuest, screen = false) {
    const device = this.guestApprover(guest);
    if (screen) this.noteScreenCapable(device?.fingerprint ?? this.candidateKey(workroomPeerGuestActor(guest)));
    if (!device) return null;
    const group = await this.host.pending(device.fingerprint, { screen });
    return this.guestApprover(guest)?.fingerprint === device.fingerprint ? group : null;
  }

  async guestApprove(guest: WorkroomPeerApprovalGuest, nonce: string, signature: string) {
    const device = this.guestApprover(guest);
    if (!device) return null;
    return this.host.approve(device.fingerprint, nonce, signature,
      () => this.guestApprover(guest)?.fingerprint === device.fingerprint);
  }

  private grantsFor(actor: Actor): Grant[] {
    if (!this.inputs.active(actor) || !this.isRegistered(actor)) return [];
    this.refresh();
    return this.record?.grants.filter(grant => sameActor(grant.requester, actor) && this.approverName(grant.approver) !== null) ?? [];
  }

  private grantFor(actor: Actor, fingerprint: string): Grant | null {
    return this.grantsFor(actor).find(grant => fingerprint === grant.approver.fingerprint) ?? null;
  }

  private prune(): void {
    for (const [id, candidate] of this.candidates) {
      if (candidate.expiresAt <= this.now() || !this.approverName(candidate)) this.candidates.delete(id);
    }
  }

  private nominate(actor: Actor, key: string) {
    if (!this.inputs.active(actor) || !this.isRegistered(actor)) return null;
    const candidate = approver(actor, key);
    return candidate ? this.storeCandidate(candidate) : null;
  }

  private storeCandidate(candidate: Approver) {
    const { actor } = candidate;
    this.prune();
    if (!this.candidates.has(actor.controllerSessionId) && this.candidates.size >= MAX_CONNECTIONS) return null;
    const publicKey = createPublicKey(this.ensureSigner()).export({ format: 'jwk' });
    const known = this.knownApprovers(this.record).map(entry => entry.approver);
    const linked = known.some(device => sameActor(device.actor, actor) &&
      device.fingerprint === candidate.fingerprint && device.guest?.ticket === candidate.guest?.ticket);
    const usedByAnother = known.some(device => !sameActor(device.actor, actor) && device.fingerprint === candidate.fingerprint);
    if (usedByAnother) return null;
    const hostPublicKey = Buffer.concat([Buffer.from([4]), Buffer.from(publicKey.x!, 'base64url'), Buffer.from(publicKey.y!, 'base64url')]).toString('base64url');
    if (!linked) this.candidates.set(actor.controllerSessionId, { ...candidate, expiresAt: this.now() + CANDIDATE_TTL_MS });
    return { hostId: this.hostId, hostPublicKey, fingerprint: candidate.fingerprint };
  }

  review(): WorkroomPeerApprovalReview {
    this.refresh();
    this.prune();
    const candidates = new Map<string, Approver>();
    for (const grant of this.knownApprovers(this.record)) {
      if (this.approverName(grant.approver)) candidates.set(grant.approver.actor.controllerSessionId, grant.approver);
    }
    for (const candidate of this.candidates.values()) candidates.set(candidate.actor.controllerSessionId, candidate);
    return {
      revision: this.record?.revision ?? 0,
      candidates: [...candidates.values()].map(candidate => ({
        sessionId: candidate.actor.controllerSessionId, fingerprint: candidate.fingerprint,
        name: this.approverName(candidate) ?? '승인 기기',
        ...(!candidate.guest || !('kind' in candidate.guest) ? { agentEligible: true } : {}),
        ...(this.screenCapable(candidate.fingerprint) ? { screenEligible: true } : {}),
      })),
      agentApprovers: (this.record?.agentApprovers ?? []).filter(entry => this.approverName(entry.approver) !== null)
        .map(({ approver }) => ({ sessionId: approver.actor.controllerSessionId, fingerprint: approver.fingerprint })),
      screenApprovers: (this.record?.screenApprovers ?? []).filter(entry => this.approverName(entry.approver) !== null)
        .map(({ approver }) => ({ sessionId: approver.actor.controllerSessionId, fingerprint: approver.fingerprint })),
      grants: (this.record?.grants ?? []).filter(grant => this.isRegistered(grant.requester) && this.approverName(grant.approver) !== null)
        .map(grant => ({ requesterSessionId: grant.requester.controllerSessionId, approverSessionId: grant.approver.actor.controllerSessionId,
          fingerprint: grant.approver.fingerprint })),
    };
  }

  private knownApprovers(record: StoredSettings | null): Array<{ approver: Approver }> {
    return [...record?.grants ?? [], ...record?.agentApprovers ?? [], ...record?.screenApprovers ?? []];
  }

  /** The owner's choice of Screen open approvers (local app only — never a relay or MCP path). Other Macs may be chosen. */
  updateScreenApprovers(expectedRevision: number, selections: readonly Selection[]): WorkroomPeerApprovalReview | null {
    return this.updateApproverList('screenApprovers', expectedRevision, selections);
  }

  updateAgentApprovers(expectedRevision: number, selections: readonly Selection[]): WorkroomPeerApprovalReview | null {
    return this.updateApproverList('agentApprovers', expectedRevision, selections);
  }

  private updateApproverList(list: 'agentApprovers' | 'screenApprovers', expectedRevision: number,
    selections: readonly Selection[]): WorkroomPeerApprovalReview | null {
    if (!pathEntryExists(this.path) || selections.length > MAX_CONNECTIONS ||
        new Set(selections.map(item => item.sessionId)).size !== selections.length) return null;
    return withPortalFileLockCoordinator(this.path, () => {
      this.refresh();
      this.prune();
      const record = this.record;
      if (!record || record.revision !== expectedRevision || record.revision >= Number.MAX_SAFE_INTEGER) return null;
      const revision = record.revision + 1;
      const next: AgentApprover[] = [];
      const known = this.knownApprovers(record).map(entry => entry.approver);
      for (const { sessionId, fingerprint } of selections) {
        const candidate = [this.candidates.get(sessionId), ...known].find(device =>
          device?.actor.controllerSessionId === sessionId && device.fingerprint === fingerprint);
        if (!candidate || this.approverName(candidate) === null ||
            (list === 'agentApprovers' && candidate.guest && 'kind' in candidate.guest) ||
            (list === 'screenApprovers' && !record.screenCapable?.includes(candidate.fingerprint)) ||
            known.some(device => device.actor.controllerSessionId === sessionId && device.fingerprint !== fingerprint)) return null;
        const original = record[list]?.find(entry => entry.approver.fingerprint === fingerprint &&
          entry.approver.guest?.ticket === candidate.guest?.ticket);
        next.push(original ?? { approver: candidate, revision });
      }
      this.save({ ...record, revision, [list]: next });
      return this.review();
    });
  }

  async agentConfirmation(actor: Actor, input: AgentMobileConfirmationRequest, active: () => boolean) {
    const { requestId, operation } = input;
    const describe = (state: string, challenge = this.host.agentRequest(actor, requestId)) => ({
      requestId, state, ...(challenge ? { code: challenge.workroomSessionId.slice(0, 8), expiresAt: challenge.expiresAt } : {}),
    });
    if (!active()) return { requestId, state: 'unavailable' };
    const existing = this.host.agentRequest(actor, requestId);
    if (operation === 'request') {
      if (existing) return describe(this.host.status(actor, existing.nonce)?.state ?? 'unknown', existing);
      this.refresh();
      const choices = await Promise.all((this.record?.agentApprovers ?? []).map(async entry =>
        await this.agentApproverAvailable(entry) ? entry : null));
      if (!active()) return { requestId, state: 'unavailable' };
      // A concurrent request may have reserved this ID while we checked the other Macs.
      const reserved = this.host.agentRequest(actor, requestId);
      if (reserved) return describe(this.host.status(actor, reserved.nonce)?.state ?? 'unknown', reserved);
      const operationId = randomUUID();
      const candidates = choices.filter(entry => entry !== null).map(entry => ({
        ...actor, workroomSessionId: operationId, approverKeyFingerprint: entry.approver.fingerprint,
        grantRevision: entry.revision, purpose: AGENT_MOBILE_CONFIRMATION,
      }));
      if (!candidates.length) return describe('no-approver');
      const started = await this.host.beginMany(candidates, requestId);
      return started && active() ? describe('pending', started.challenge) : { requestId, state: 'unavailable' };
    }
    if (!existing) return describe('unknown');
    const { nonce } = existing;
    if (operation === 'cancel') return describe(this.host.cancel(actor, nonce)?.state ?? 'unknown');
    const state = this.host.status(actor, nonce)?.state ?? 'unknown';
    if (state === 'consumed') return describe('confirmed');
    if (state !== 'approved') return describe(state);
    const bindings = this.host.approvedForAgent(actor, requestId, nonce);
    const ready = await Promise.all(bindings.map(async binding => {
      const current = this.agentApprover(binding.approverKeyFingerprint);
      return current?.revision === binding.grantRevision && await this.agentApproverAvailable(current);
    }));
    if (!active()) return { requestId, state: 'unavailable' };
    for (const [index, binding] of bindings.entries()) {
      if (ready[index] && this.host.consume(binding, nonce)) return describe('confirmed');
    }
    return describe(this.host.status(actor, nonce)?.state === 'consumed' ? 'confirmed' : 'unavailable');
  }

  /** How many Screen open approvers are reachable now (a registered phone, or another Mac that answers). */
  async screenApproverCount(): Promise<number> {
    this.refresh();
    const ready = await Promise.all((this.record?.screenApprovers ?? []).map(entry =>
      this.screenCapable(entry.approver.fingerprint) && this.screenApproverAvailable(entry)));
    return ready.filter(Boolean).length;
  }

  /**
   * Put one Screen open out to every reachable Screen approver (one group, one nonce each, 90 s). The label comes from the
   * listener's `screenRequest`, so a challenge whose connection already ended is never issued.
   */
  async screenOpen(open: ScreenPeerOpen, active: () => boolean): Promise<{ nonce: string; expiresAt: number; approvers: number } | null> {
    this.refresh();
    // Only an approver whose app reads Screen opens gets one (review 2026-12-17).
    const choices = await Promise.all((this.record?.screenApprovers ?? []).map(async entry =>
      this.screenCapable(entry.approver.fingerprint) && await this.screenApproverAvailable(entry) ? entry : null));
    if (!active()) return null;
    const candidates = choices.filter(entry => entry !== null).map(entry => ({
      ...screenActor(open), workroomSessionId: open.openId, approverKeyFingerprint: entry.approver.fingerprint,
      grantRevision: entry.revision, purpose: SCREEN_WORKROOM_PEER_OPEN,
    }));
    if (!candidates.length) return null;
    const started = await this.host.beginMany(candidates, randomUUID());
    if (!started || !active()) {
      if (started) this.host.cancel(screenActor(open), started.challenge.nonce);
      return null;
    }
    return { nonce: started.challenge.nonce, expiresAt: started.challenge.expiresAt, approvers: candidates.length };
  }

  /** Where a Screen open stands: 'pending', 'approved', or why it is over. */
  screenOpenState(open: ScreenPeerOpen, nonce: string): string {
    return this.host.status(screenActor(open), nonce)?.state ?? 'unknown';
  }

  /**
   * Spend the approval of this exact open, once. Synchronous: the listener calls it in the same turn it creates the session,
   * after its fresh Screen verdict, so nothing can come between the spend and the session it opens.
   */
  consumeScreenOpen(open: ScreenPeerOpen, nonce: string): boolean {
    for (const binding of this.host.approvedForScreen(screenActor(open), open.openId, nonce)) {
      if (this.screenApprover(binding.approverKeyFingerprint)?.revision !== binding.grantRevision) continue;
      if (this.host.consume(binding, nonce)) return true;
    }
    return false;
  }

  cancelScreenOpen(open: ScreenPeerOpen, nonce: string): void {
    this.host.cancel(screenActor(open), nonce);
  }

  /** Tells the waiting connection the moment an approver approved (it still checks everything again). */
  onScreenApproved(listener: (nonce: string) => void): () => void {
    return this.host.onApproved(listener);
  }

  private async screenApproverAvailable(entry: AgentApprover): Promise<boolean> {
    const current = this.screenApprover(entry.approver.fingerprint);
    if (current?.revision !== entry.revision) return false;
    try {
      return !current.approver.guest || await this.inputs.guestAvailable?.(current.approver.guest) === true &&
        this.screenApprover(entry.approver.fingerprint)?.revision === entry.revision;
    } catch {
      return false;
    }
  }

  private async agentApproverAvailable(entry: AgentApprover) {
    const current = this.agentApprover(entry.approver.fingerprint);
    if (current?.revision !== entry.revision) return false;
    try {
      return !current.approver.guest || await this.inputs.guestAvailable?.(current.approver.guest) === true &&
        this.agentApprover(entry.approver.fingerprint)?.revision === entry.revision;
    } catch {
      return false;
    }
  }

  update(expectedRevision: number, requesterSessionId: string, selection: Selection | null): WorkroomPeerApprovalReview | null {
    return this.updateMany(expectedRevision, requesterSessionId, selection ? [selection] : []);
  }

  updateMany(expectedRevision: number, requesterSessionId: string, selections: readonly Selection[]): WorkroomPeerApprovalReview | null {
    if (selections.length > MAX_CONNECTIONS || new Set(selections.map(item => item.sessionId)).size !== selections.length) return null;
    if (!pathEntryExists(this.path)) return null;
    return withPortalFileLockCoordinator(this.path, () => this.updateLocked(expectedRevision, requesterSessionId, selections));
  }

  private updateLocked(expectedRevision: number, requesterSessionId: string, selections: readonly Selection[]): WorkroomPeerApprovalReview | null {
    this.refresh();
    this.prune();
    const record = this.record;
    const requester = this.inputs.registration(requesterSessionId);
    if (!record || record.revision !== expectedRevision || !requester || record.revision >= Number.MAX_SAFE_INTEGER) return null;
    const own = record.grants.filter(grant => sameActor(grant.requester, requester.actor));
    let remaining = record.grants.filter(grant => this.isRegistered(grant.requester) && this.approverName(grant.approver) !== null &&
      !sameActor(grant.requester, requester.actor));
    const revision = record.revision + 1;
    const granted: Grant[] = [];
    for (const selection of selections) {
      const nominated = this.candidates.get(selection.sessionId);
      const existing = record.grants.find(grant => grant.approver.actor.controllerSessionId === selection.sessionId &&
        grant.approver.fingerprint === selection.fingerprint)?.approver;
      const candidate = nominated?.fingerprint === selection.fingerprint ? nominated : existing;
      if (!candidate || candidate.fingerprint !== selection.fingerprint || this.approverName(candidate) === null ||
          requester.actor.requesterDeviceId === candidate.actor.requesterDeviceId ||
          [...record.agentApprovers ?? [], ...record.screenApprovers ?? []].some(entry => entry.approver.actor.controllerSessionId === selection.sessionId &&
            entry.approver.fingerprint !== selection.fingerprint) ||
          [...remaining, ...granted].some(grant => grant.approver.fingerprint === candidate.fingerprint && !sameActor(grant.approver.actor, candidate.actor))) return null;
      // Approving a new key for this device revokes its older key. Each requester authorizes the replacement separately.
      remaining = remaining.filter(grant => !sameActor(grant.approver.actor, candidate.actor) || grant.approver.fingerprint === candidate.fingerprint);
      const unchanged = own.find(grant => sameActor(grant.approver.actor, candidate.actor) &&
        grant.approver.fingerprint === candidate.fingerprint && grant.approver.guest?.ticket === candidate.guest?.ticket);
      granted.push(unchanged ?? { requester: requester.actor, approver: {
        actor: candidate.actor, key: candidate.key, fingerprint: candidate.fingerprint, ...(candidate.guest ? { guest: candidate.guest } : {}),
      }, revision });
    }
    if (own.length === granted.length && granted.every(grant => own.includes(grant))) return this.review();
    const grants = [...remaining, ...granted];
    if (grants.length > MAX_GRANTS || new Set(grants.map(grant => grant.requester.controllerSessionId)).size > MAX_CONNECTIONS) return null;
    this.save({ ...record, revision, grants });
    for (const selection of selections) {
      if (this.candidates.get(selection.sessionId)?.fingerprint === selection.fingerprint) this.candidates.delete(selection.sessionId);
    }
    return this.review();
  }
}
