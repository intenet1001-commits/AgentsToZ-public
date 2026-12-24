import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { withPortalFileLockCoordinator } from './portalFileLock';
import { pathEntryExists, readPrivateFileStrict, writePrivateFileAtomically } from './remoteControlHostVault';
import { isCommunityDeviceRef } from './remoteCommunity';
import { type WorkroomPeerApprovalForward } from './workroomPeerApprovalForward';
import { isWorkroomPeerPublicKey, parseWorkroomPeerApprovalRelayResult } from './workroomPeerApprovalRelay';
import { workroomPeerApprovalFingerprint, workroomPeerApprovalSignature, workroomPeerApprovalUuid } from './workroomPeerApprovalProtocol';

export const WORKROOM_MAC_PEER_APPROVAL_PATH = '/api/viewer/workroom-peer-approval';
const MAX_PEERS = 16;
const PIN_TTL_MS = 90_000;
type Peer = { deviceId: string; fingerprint: string; hostId: string };
type Stored = { version: 1; secret: string; peers: Peer[] };
type Pending = Peer & { expiresAt: number };

function record(input: unknown): Record<string, unknown> | null {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : null;
}
function exact(row: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key));
}
function peer(input: unknown): input is Peer {
  const row = record(input);
  return !!row && exact(row, ['deviceId', 'fingerprint', 'hostId']) && workroomPeerApprovalUuid(row.deviceId) &&
    workroomPeerApprovalFingerprint(row.fingerprint) && workroomPeerApprovalUuid(row.hostId);
}

/** Private local state for the signed Viewer only. A Mac becomes an approver after the Viewer has pinned the host key. */
export class WorkroomMacPeerApproval {
  private readonly file: string;
  private readonly pending = new Map<string, Pending>();
  constructor(private readonly directory: string, private readonly carrier: () => WorkroomPeerApprovalForward | undefined,
              private readonly now: () => number = Date.now) {
    this.file = join(directory, 'workroom-mac-peer-approval.json');
  }

  private load(): Stored | null {
    const bytes = readPrivateFileStrict(this.file);
    if (bytes === null && !pathEntryExists(this.file)) return null;
    if (!bytes || Buffer.byteLength(bytes) > 9_000) throw Error('MAC_WORKROOM_APPROVAL_STORE');
    const data = record(JSON.parse(bytes));
    if (!data || !exact(data, ['version', 'secret', 'peers']) || data.version !== 1 ||
        typeof data.secret !== 'string' || !/^[0-9a-f]{64}$/.test(data.secret) || !Array.isArray(data.peers) ||
        data.peers.length > MAX_PEERS || !data.peers.every(peer) ||
        new Set(data.peers.map(item => item.deviceId)).size !== data.peers.length) throw Error('MAC_WORKROOM_APPROVAL_STORE');
    return { version: 1, secret: data.secret, peers: data.peers };
  }

  ticketKey(): Uint8Array | null {
    try {
      const stored = this.load();
      return stored ? Buffer.from(stored.secret, 'hex') : null;
    } catch { return null; }
  }

  keyRegistered(deviceId: string, fingerprint: string): boolean {
    try { return this.load()?.peers.some(row => row.deviceId === deviceId && row.fingerprint === fingerprint) ?? false; }
    catch { return false; }
  }

  private mutate(update: (data: Stored) => boolean): boolean {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    return withPortalFileLockCoordinator(this.file, () => {
      const current = this.load();
      const data: Stored = current ?? { version: 1, secret: randomBytes(32).toString('hex'), peers: [] };
      if (!update(data)) return false;
      writePrivateFileAtomically(this.directory, this.file, JSON.stringify(data));
      return true;
    });
  }

  async handle(input: unknown, active: () => boolean): Promise<unknown> {
    const request = record(input), link = this.carrier();
    if (!request || !link || !active()) return null;
    const { operation, ref, deviceId, hostId, publicKey, fingerprint, nonce, signature } = request;
    if (operation === 'routes' && exact(request, ['operation'])) return link.macRoutes(active);
    if (!isCommunityDeviceRef(ref) || !workroomPeerApprovalUuid(deviceId)) return null;
    const fields = ['operation', 'ref', 'deviceId'];
    if (operation === 'identify' && exact(request, fields)) {
      return this.response(await link.forwardMac(ref, deviceId, { action: 'identify' }, null, active), operation);
    }
    if (operation === 'enroll' && exact(request, [...fields, 'hostId', 'publicKey']) &&
        workroomPeerApprovalUuid(hostId) && isWorkroomPeerPublicKey(publicKey)) {
      const key = createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest('hex');
      const prior = this.load()?.peers.find(item => item.deviceId === deviceId);
      if (prior && (prior.hostId !== hostId || prior.fingerprint !== key)) return null;
      if (!this.ticketKey() && !this.mutate(() => true)) return null;
      const reply = record(this.response(await link.forwardMac(ref, deviceId, { action: 'enroll', publicKey }, key, active), operation));
      if (!reply || reply.fingerprint !== key || reply.hostId !== hostId || !active()) return null;
      for (const [id, item] of this.pending) if (item.expiresAt <= this.now()) this.pending.delete(id);
      if (!this.pending.has(deviceId) && this.pending.size >= MAX_PEERS) return null;
      this.pending.set(deviceId, { deviceId, fingerprint: key, hostId, expiresAt: this.now() + PIN_TTL_MS });
      return reply;
    }
    if (!workroomPeerApprovalFingerprint(fingerprint)) return null;
    if (operation === 'confirm' && exact(request, [...fields, 'hostId', 'fingerprint']) && workroomPeerApprovalUuid(hostId)) {
      const routes = await link.macRoutes(active);
      if (!routes?.routes.some(route => route.ref === ref && route.deviceId === deviceId) || !active()) return null;
      const existing = this.load()?.peers.find(item => item.deviceId === deviceId);
      if (existing) return existing.hostId === hostId && existing.fingerprint === fingerprint ? { confirmed: true } : null;
      const pending = this.pending.get(deviceId);
      if (!pending || pending.expiresAt <= this.now() || pending.hostId !== hostId || pending.fingerprint !== fingerprint) return null;
      if (!this.mutate(data => {
        const existing = data.peers.find(item => item.deviceId === deviceId);
        if (existing) return existing.hostId === hostId && existing.fingerprint === fingerprint;
        if (data.peers.length >= MAX_PEERS) return false;
        data.peers.push({ deviceId, hostId, fingerprint });
        return true;
      })) return null;
      this.pending.delete(deviceId);
      return { confirmed: true };
    }
    if (operation === 'inbox' && exact(request, [...fields, 'fingerprint'])) {
      // Screen opens too (`inbox-screen`); a Mac that predates them refuses that, and then the plain inbox is read. Reads only:
      // reading again sends nothing that could act twice.
      const screen = this.response(await link.forwardMac(ref, deviceId, { action: 'inbox-screen' }, fingerprint, active), operation);
      if (screen !== null || !active()) return screen;
      return this.response(await link.forwardMac(ref, deviceId, { action: 'inbox' }, fingerprint, active), operation);
    }
    if (operation === 'approve' && exact(request, [...fields, 'fingerprint', 'nonce', 'signature']) &&
        workroomPeerApprovalFingerprint(nonce) && workroomPeerApprovalSignature(signature)) {
      return this.response(await link.forwardMac(ref, deviceId, { action: 'approve', nonce, signature }, fingerprint, active), operation);
    }
    return null;
  }

  private response(body: unknown, operation: 'identify' | 'enroll' | 'inbox' | 'approve') {
    const result = parseWorkroomPeerApprovalRelayResult({
      type: 'workroom-peer-approval.result', requestId: crypto.randomUUID(), ok: true, body,
    });
    if (result?.ok !== true) return null;
    const value = result.body;
    if (Array.isArray(value)) return operation === 'inbox' ? value : null;
    if (operation === 'identify' && 'hostId' in value && Object.keys(value).length === 1) return value;
    if (operation === 'enroll' && 'hostPublicKey' in value) return value;
    if (operation === 'approve' && 'state' in value && value.state === 'approved') return value;
    return null;
  }
}
